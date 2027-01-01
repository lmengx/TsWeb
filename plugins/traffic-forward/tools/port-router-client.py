#!/usr/bin/env python3
"""Authenticated SSH proxy and TLS process terminal. Python 3.9+, no packages."""
import argparse
import hashlib
import hmac
import os
import json
import socket
import ssl
import struct
import sys
import threading
from pathlib import Path

PATH = "/_tsweb/ssh"


def read_header(connection):
    data = bytearray()
    while len(data) < 16384:
        value = connection.recv(1)
        if not value:
            raise ConnectionError("router closed the handshake")
        data.extend(value)
        if data.endswith(b"\r\n\r\n"):
            return data.decode("ascii")
    raise ConnectionError("router response header too large")


def connect(host, port, secret, timeout=10, path=PATH):
    connection = socket.create_connection((host, port), timeout=timeout)
    try:
        connection.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        request = f"CONNECT {path} HTTP/1.1\r\nHost: tsweb-router\r\n\r\n"
        connection.sendall(request.encode("ascii"))
        challenge = read_header(connection)
        if not challenge.startswith("HTTP/1.1 407 "):
            raise ConnectionError("router rejected challenge: " + challenge.split("\r\n")[0])
        nonces = [line.split(":", 1)[1].strip() for line in challenge.split("\r\n") if line.lower().startswith("x-tsweb-nonce:")]
        if len(nonces) != 1 or len(nonces[0]) != 64 or any(c not in "0123456789abcdef" for c in nonces[0]):
            raise ConnectionError("invalid router challenge")
        key = hashlib.sha256(secret.encode("utf-8")).digest()
        proof = hmac.new(key, f"TSWEB-FORWARD/1\n{path}\n{nonces[0]}".encode("ascii"), hashlib.sha256).hexdigest()
        connection.sendall(f"CONNECT {path} HTTP/1.1\r\nHost: tsweb-router\r\nX-TSWeb-Proof: {proof}\r\n\r\n".encode("ascii"))
        response = read_header(connection)
        if not response.startswith("HTTP/1.1 200 "):
            raise PermissionError("router denied access: " + response.split("\r\n")[0])
        connection.settimeout(None)
        return connection
    except BaseException:
        connection.close()
        raise


def stdio_proxy(connection):
    if sys.platform == "win32":
        import msvcrt
        msvcrt.setmode(sys.stdin.fileno(), os.O_BINARY)
        msvcrt.setmode(sys.stdout.fileno(), os.O_BINARY)

    def upload():
        try:
            while True:
                data = os.read(sys.stdin.fileno(), 32768)
                if not data:
                    connection.shutdown(socket.SHUT_WR)
                    return
                connection.sendall(data)
        except OSError:
            try:
                connection.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass

    threading.Thread(target=upload, daemon=True).start()
    while True:
        data = connection.recv(32768)
        if not data:
            return
        # os.write can perform a partial write on a pipe.
        while data:
            written = os.write(sys.stdout.fileno(), data)
            data = data[written:]


def relay(client, args, secret):
    with client:
        try:
            with connect(args.host, args.port, secret) as upstream:
                def upload():
                    try:
                        while True:
                            data = client.recv(32768)
                            if not data:
                                upstream.shutdown(socket.SHUT_WR)
                                return
                            upstream.sendall(data)
                    except OSError:
                        try:
                            upstream.shutdown(socket.SHUT_RDWR)
                        except OSError:
                            pass
                worker = threading.Thread(target=upload, daemon=True)
                worker.start()
                while True:
                    data = upstream.recv(32768)
                    if not data:
                        break
                    client.sendall(data)
                try:
                    client.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
                worker.join(timeout=1)
        except OSError as exc:
            print(f"port-router: {exc}", file=sys.stderr)


def read_exact(connection, length):
    data = bytearray()
    while len(data) < length:
        chunk = connection.recv(length - len(data))
        if not chunk:
            raise ConnectionError("terminal connection closed")
        data.extend(chunk)
    return bytes(data)


def read_frame(connection):
    header = read_exact(connection, 5)
    length = struct.unpack("!I", header[1:])[0]
    if length > 32768:
        raise ConnectionError("terminal frame too large")
    return header[0], read_exact(connection, length)


def write_frame(connection, kind, data):
    connection.sendall(bytes([kind]) + struct.pack("!I", len(data)) + data)


def process_terminal(args, secret):
    fingerprint = (args.fingerprint or os.environ.get("TSWEB_FORWARD_FINGERPRINT", "")).replace(":", "").lower()
    if len(fingerprint) != 64 or any(c not in "0123456789abcdef" for c in fingerprint):
        raise ValueError("process terminal requires --fingerprint from the trusted TSWeb UI or console status")
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE  # Certificate is authenticated by its REQUIRED pinned SHA-256 below.
    with connect(args.host, args.port, secret, path="/_tsweb/terminal") as raw:
        raw.settimeout(10)
        with context.wrap_socket(raw, server_hostname=args.host) as connection:
            actual = hashlib.sha256(connection.getpeercert(binary_form=True)).hexdigest()
            if not hmac.compare_digest(actual, fingerprint):
                raise ssl.SSLError("terminal certificate fingerprint mismatch; verify with the server administrator")
            kind, nonce = read_frame(connection)
            if kind != 6 or len(nonce) != 64:
                raise ConnectionError("missing TLS credential challenge")
            key = hashlib.sha256(secret.encode("utf-8")).digest()
            proof = hmac.new(key, b"TSWEB-TERMINAL-TLS/1\n" + nonce, hashlib.sha256).digest()
            write_frame(connection, 7, proof)
            write_frame(connection, 0, json.dumps({"command": args.execute}, ensure_ascii=False).encode("utf-8"))
            connection.settimeout(None)

            def upload():
                try:
                    while True:
                        data = os.read(sys.stdin.fileno(), 16384)
                        if not data:
                            write_frame(connection, 4, b"")
                            return
                        write_frame(connection, 1, data)
                except OSError:
                    pass

            if args.execute is not None:
                write_frame(connection, 4, b"")
            else:
                print("Process terminal: commands run as the TShock process user. Type exit to close. No PTY/full-screen apps.", file=sys.stderr)
                threading.Thread(target=upload, daemon=True).start()
            while True:
                kind, data = read_frame(connection)
                if kind == 3:
                    if len(data) != 4:
                        raise ConnectionError("invalid terminal exit status")
                    return struct.unpack("!i", data)[0]
                if kind not in (1, 2):
                    raise ConnectionError("unexpected terminal output frame")
                stream = sys.stdout.buffer if kind == 1 else sys.stderr.buffer
                stream.write(data)
                stream.flush()


def main():
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8", errors="backslashreplace")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, help="public game server hostname or IP")
    parser.add_argument("--port", type=int, default=7777, help="public GAME port")
    parser.add_argument("--credential-file", type=Path, help="private file containing the generated credential")
    parser.add_argument("--listen", type=int, metavar="LOCAL_PORT", help="listen on 127.0.0.1 instead of using SSH ProxyCommand stdio")
    parser.add_argument("--terminal", action="store_true", help="TLS process terminal running as the TShock user; no system SSH credentials")
    parser.add_argument("--exec", dest="execute", help="execute a command through the process terminal and return its exit status")
    parser.add_argument("--fingerprint", help="pinned process-terminal TLS SHA-256 from the trusted UI/console")
    args = parser.parse_args()
    if not 1 <= args.port <= 65535 or (args.listen is not None and not 1 <= args.listen <= 65535):
        parser.error("port must be in 1..65535")
    secret = args.credential_file.read_text(encoding="utf-8").strip() if args.credential_file else os.environ.get("TSWEB_FORWARD_SECRET", "").strip()
    if len(secret) != 64 or any(c not in "0123456789abcdef" for c in secret):
        parser.error("set TSWEB_FORWARD_SECRET or --credential-file to the 64-character credential")
    try:
        if args.terminal or args.execute is not None:
            if args.listen:
                parser.error("--listen cannot be combined with --terminal/--exec")
            return process_terminal(args, secret)
        if args.listen:
            with socket.socket() as listener:
                listener.bind(("127.0.0.1", args.listen))
                listener.listen(16)
                print(f"port-router: listening on 127.0.0.1:{args.listen}; Ctrl+C to stop", file=sys.stderr)
                while True:
                    client, _ = listener.accept()
                    threading.Thread(target=relay, args=(client, args, secret), daemon=True).start()
        else:
            with connect(args.host, args.port, secret) as connection:
                stdio_proxy(connection)
    except KeyboardInterrupt:
        return 130
    except (OSError, ValueError) as exc:
        print(f"port-router: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
