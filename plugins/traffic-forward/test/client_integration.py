"""Run against the explicitly started loopback preview, never a production server."""
import ctypes
import hashlib
import importlib.util
import json
import os
import ssl
import subprocess
import sys
import unittest
import urllib.request
from pathlib import Path
sys.dont_write_bytecode = True

ROOT = Path(__file__).resolve().parents[1]
CLIENT = ROOT / "tools" / "port-router-client.py"
spec = importlib.util.spec_from_file_location("port_router_client", CLIENT)
client = importlib.util.module_from_spec(spec)
spec.loader.exec_module(client)


def api(action, data=None):
    request = urllib.request.Request("http://127.0.0.1:4317/api/traffic-forward/" + action, data=None if data is None else json.dumps(data).encode(), headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=15) as response:
        return json.load(response)


class ClientIntegration(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        snapshot = api("status")
        if snapshot["gamePort"] != 17777:
            raise RuntimeError("this test only runs against the dedicated local protocol preview")
        cls.original = snapshot["config"]
        value = api("credential", {"expectedRevision": snapshot["revision"]})
        cls.secret = value["secret"]
        cls.fingerprint = value["snapshot"]["terminalFingerprint"]
        config = {**cls.original, "enabled": True, "httpEnabled": True, "sshEnabled": True, "terminalEnabled": True, "sshPort": 12222}
        api("config", {"config": config, "expectedRevision": value["snapshot"]["revision"]})

    @classmethod
    def tearDownClass(cls):
        value = api("credential", {"expectedRevision": api("status")["revision"]})
        api("config", {"config": cls.original, "expectedRevision": value["snapshot"]["revision"]})

    def cli(self, *arguments, **kwargs):
        if "input" in kwargs:
            kwargs["input"] = kwargs["input"].encode("utf-8")
        value = subprocess.run([sys.executable, str(CLIENT), "--host", "127.0.0.1", "--port", "17777", *arguments], env={**os.environ, "TSWEB_FORWARD_SECRET": self.secret, "PYTHONUTF8": "1"}, capture_output=True, timeout=20, **kwargs)
        value.stdout = value.stdout.decode("utf-8")
        value.stderr = value.stderr.decode("utf-8")
        return value

    def test_ssh_client_binary_relay(self):
        with client.connect("127.0.0.1", 17777, self.secret) as connection:
            banner = bytearray()
            while not banner.endswith(b"\r\n"):
                banner.extend(connection.recv(1))
            self.assertTrue(banner.startswith(b"SSH-2.0-LoopbackFixture"))
            payload = bytes(range(256)) * 16
            connection.sendall(payload)
            self.assertEqual(client.read_exact(connection, len(payload)), payload)

    def test_ssh_proxycommand_stdio_binary(self):
        payload = bytes(range(256)) * 32
        value = subprocess.run([sys.executable, str(CLIENT), "--host", "127.0.0.1", "--port", "17777"], input=payload, env={**os.environ, "TSWEB_FORWARD_SECRET": self.secret, "PYTHONUTF8": "1"}, capture_output=True, timeout=15)
        self.assertEqual(value.returncode, 0, value.stderr)
        self.assertEqual(value.stdout, b"SSH-2.0-LoopbackFixture\r\n" + payload)

    def test_process_exec_output_and_exit_status(self):
        command = "Write-Output PYTHON-CLIENT-OK; exit 9" if os.name == "nt" else "printf PYTHON-CLIENT-OK; exit 9"
        value = self.cli("--exec", command, "--fingerprint", self.fingerprint)
        self.assertEqual(value.returncode, 9, value.stderr)
        self.assertIn("PYTHON-CLIENT-OK", value.stdout)
        self.assertEqual(value.stderr, "")

    def test_process_unicode_stdout_and_stderr(self):
        command = "Write-Output '中文输出'; [Console]::Error.WriteLine('中文错误'); exit 0" if os.name == "nt" else "printf '中文输出'; printf '中文错误' >&2"
        value = self.cli("--exec", command, "--fingerprint", self.fingerprint)
        self.assertEqual(value.returncode, 0)
        self.assertIn("中文输出", value.stdout)
        self.assertIn("中文错误", value.stderr)

    def test_process_terminal_survives_unrelated_config_changes(self):
        process = subprocess.Popen([sys.executable, str(CLIENT), "--host", "127.0.0.1", "--port", "17777", "--terminal", "--fingerprint", self.fingerprint], env={**os.environ, "TSWEB_FORWARD_SECRET": self.secret, "PYTHONUTF8": "1"}, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8")
        original = api("status")["config"]
        try:
            first = "Write-Output SESSION-READY\n" if os.name == "nt" else "echo SESSION-READY\n"
            process.stdin.write(first)
            process.stdin.flush()
            self.assertIn("SESSION-READY", process.stdout.readline())
            snapshot = api("status")
            changed = {**snapshot["config"], "sshEnabled": False, "httpPort": 17878, "maxSshSessions": 3}
            api("config", {"config": changed, "expectedRevision": snapshot["revision"]})
            command = "Write-Output STILL-CONNECTED\nexit\n" if os.name == "nt" else "echo STILL-CONNECTED\nexit\n"
            stdout, stderr = process.communicate(command, timeout=10)
            self.assertEqual(process.returncode, 0, stderr)
            self.assertIn("STILL-CONNECTED", stdout)
        finally:
            if process.poll() is None:
                process.terminate()
                process.communicate(timeout=5)
            snapshot = api("status")
            api("config", {"config": original, "expectedRevision": snapshot["revision"]})

    def test_process_interactive_shell(self):
        command = "Write-Output INTERACTIVE-OK\nexit\n" if os.name == "nt" else "printf INTERACTIVE-OK\nexit\n"
        value = self.cli("--terminal", "--fingerprint", self.fingerprint, input=command)
        self.assertEqual(value.returncode, 0, value.stderr)
        self.assertIn("INTERACTIVE-OK", value.stdout)

    def test_wrong_certificate_fingerprint_refused(self):
        value = self.cli("--exec", "echo SHOULD-NOT-RUN", "--fingerprint", "0" * 64)
        self.assertEqual(value.returncode, 1)
        self.assertIn("fingerprint mismatch", value.stderr)
        self.assertNotIn("SHOULD-NOT-RUN", value.stdout)

    def test_wrong_tunnel_credential_refused(self):
        with self.assertRaises(PermissionError):
            client.connect("127.0.0.1", 17777, "0" * 64)

    def test_tls_requires_fresh_inner_proof(self):
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.check_hostname = False
        context.verify_mode = ssl.CERT_NONE
        with client.connect("127.0.0.1", 17777, self.secret, path="/_tsweb/terminal") as raw:
            with context.wrap_socket(raw, server_hostname="localhost") as connection:
                self.assertEqual(hashlib.sha256(connection.getpeercert(binary_form=True)).hexdigest(), self.fingerprint)
                kind, _ = client.read_frame(connection)
                self.assertEqual(kind, 6)
                client.write_frame(connection, 7, bytes(32))
                with self.assertRaises((ConnectionError, OSError)):
                    client.read_frame(connection)

    def test_z_rotation_disconnects_terminal_and_terminates_its_process(self):
        command = 'Write-Output ("CHILD:" + $PID); Start-Sleep -Seconds 30' if os.name == "nt" else 'echo CHILD:$$; sleep 30'
        process = subprocess.Popen([sys.executable, str(CLIENT), "--host", "127.0.0.1", "--port", "17777", "--exec", command, "--fingerprint", self.fingerprint], env={**os.environ, "TSWEB_FORWARD_SECRET": self.secret}, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8")
        try:
            first = process.stdout.readline().strip()
            self.assertTrue(first.startswith("CHILD:"), first)
            pid = int(first.split(":")[1])
            api("credential", {"expectedRevision": api("status")["revision"]})
            process.communicate(timeout=10)
            self.assertNotEqual(process.returncode, 0)
            if os.name == "nt":
                kernel = ctypes.WinDLL("kernel32", use_last_error=True)
                kernel.OpenProcess.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
                kernel.OpenProcess.restype = ctypes.c_void_p
                kernel.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
                kernel.CloseHandle.argtypes = [ctypes.c_void_p]
                handle = kernel.OpenProcess(0x100000, 0, pid)
                if handle:
                    try:
                        self.assertEqual(kernel.WaitForSingleObject(handle, 5000), 0, "terminal child still running after revocation")
                    finally:
                        kernel.CloseHandle(handle)
        finally:
            if process.poll() is None:
                process.terminate()
                process.communicate(timeout=5)


if __name__ == "__main__":
    unittest.main(verbosity=2)
