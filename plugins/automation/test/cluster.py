"""Acceptance of the shipped Vue page through the actual Cordis host and two native games."""
import json
import hashlib
import os
import shutil
import socket
import subprocess
import sqlite3
from contextlib import closing
import sys
import tempfile
import tarfile
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
sys.dont_write_bytecode = True
import secrets, socket, psutil, struct

def require(condition, message):
    if not condition:
        raise ValueError(message)

def world_info(path):
    with path.open("rb") as handle:
        magic = handle.read(26)
        require(len(magic) == 26 and magic[4:12] == b"relogic\x02", "请选择有效的 Terraria 世界文件")
        version, = struct.unpack_from("<i", magic)
        count, = struct.unpack_from("<h", magic, 24)
        require(1 < count <= 64, "世界分段无效")
        offsets = struct.unpack("<" + "i" * count, handle.read(count * 4))
        size = path.stat().st_size
        require(26 + 4 * count <= offsets[0] and list(offsets) == sorted(offsets) and offsets[-1] < size, "世界文件截断")
        def string():
            length = 0
            for shift in range(0, 28, 7):
                byte = handle.read(1)[0]
                length |= (byte & 127) << shift
                if byte < 128:
                    require(0 < length <= 2048, "世界名无效")
                    return handle.read(length).decode("utf-8")
            raise ValueError("世界名无效")
        handle.seek(offsets[0])
        name = string()
        handle.seek(offsets[-1])
        require(handle.read(1) == b"\x01" and string() == name, "世界尾部校验失败")
        identity, = struct.unpack("<i", handle.read(4))
        require(handle.tell() == size, "世界长度异常")
        return {"worldId": identity, "worldName": name, "version": version}



def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1",0))
        return sock.getsockname()[1]
def read(file):
    return json.loads(file.read_text(encoding="utf-8-sig"))
def write_json(path,val):
    path.write_text(json.dumps(val,ensure_ascii=False),encoding="utf8")

ROOT = Path(__file__).resolve().parents[3]
PLUGIN = ROOT / "plugins" / "automation"


def request(url, body=None, token=None, server=None):
    headers={"Content-Type":"application/json"}
    if token: headers["Authorization"]="Bearer "+token
    if server: headers["x-server-id"]=server
    req=urllib.request.Request(url, data=None if body is None else json.dumps(body).encode(),headers=headers)
    try: return json.load(urllib.request.urlopen(req,timeout=100))
    except urllib.error.HTTPError as e:
        if e.code==409:raise RuntimeError(json.loads(e.read())["error"]) from None
        raise


def wait(func,timeout=90):
    end=time.monotonic()+timeout
    error=None
    while time.monotonic()<end:
        try: return func()
        except (ValueError, OSError) as exc:
            error=exc
            time.sleep(.4)
    raise RuntimeError(str(error))


def run(source, base, old, new, output):
    output.mkdir(exist_ok=True,parents=True)
    # Place the host fixture below the worktree so ESM resolves the actual project dependencies.
    with tempfile.TemporaryDirectory(prefix="automation-accept-",dir=ROOT/"tmp") as folder:
        sandbox=Path(folder); data=sandbox/"data"; profiles={}; processes=[]; game={}; servers=[]
        handles=[]
        def spawn(cmd,name,**opts):
            log=(sandbox/(name+".log")).open("wb")
            handles.append(log)
            p=subprocess.Popen(cmd,stdout=log,stderr=log,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0),**opts)
            processes.append(p); return p
        try:
            packages=sandbox/"plugins"; packages.mkdir()
            names=("accounts","web","servers","base","automation","data-items","data-projectiles","world-preview","house","anti-cheat")
            entries=[]
            for name in names:
                src=ROOT/"plugins"/name
                dst=packages/name
                package_dir=os.environ.get("TSWEB_AUTOMATION_PACKAGES")
                archive=Path(package_dir or ".")/(name+"-"+read(src/"package.json")["version"]+".tgz")
                if os.environ.get("AUTO2_PACKAGES_ONLY"):
                    require(bool(package_dir), "测试包目录未配置")
                    candidates=list(Path(package_dir).glob(name+"-[0-9]*.tgz"))
                    require(len(candidates)==1,"测试包缺失或有多个版本 "+name)
                    archive=candidates[0]
                if package_dir and archive.exists():
                    with tarfile.open(archive) as tar:
                        assert all(f.name.split("/")[0]==name for f in tar.getmembers())
                        tar.extractall(packages,filter="data")
                else:
                    shutil.copytree(src,dst,ignore=shutil.ignore_patterns("test","ui","obj","bin","node_modules","*.pdb","*.cs","*.csproj","__pycache__"))
                package=read(dst/"package.json")
                require(package["name"]==name,"测试包名称不匹配")
                entries.append({"name":name,"version":package["version"],"enabled":True,"source":"local","deployments":{}})
            # Host sync must serve the same candidate as the native fixture.
            # A stale source-tree DLL can otherwise downgrade Base on connection.
            if (packages/"base"/"plugin"/"Base.dll").read_bytes()!=base.read_bytes():
                shutil.copy2(base, packages/"base"/"plugin"/"Base.dll")
            (data/"servers").mkdir(parents=True)
            (data/"automation").mkdir()
            write_json(data/"plugins.json",{"plugins":entries})
            game_ports={}
            for sid in ("A","B"):
                root=sandbox/("game-"+sid);root.mkdir()
                for name in ("bin","x64"):
                    shutil.copytree(source/name,root/name)
                for name in ("TShock.Server.exe","GeoIP.dat"):
                    shutil.copy2(source/name,root/name)
                gplugins=root/"ServerPlugins";gplugins.mkdir()
                for f in (source/"ServerPlugins").glob("TShockAPI.*"):shutil.copy2(f,gplugins/f.name)
                if receiver := os.environ.get("TSWEB_TEST_RECEIVER"):
                    shutil.copy2(receiver,gplugins/"TsWebHost.dll")
                    gplugins=gplugins/"tsweb"
                    gplugins.mkdir()
                world=root/"original.wld";shutil.copy2(old,world)
                saved=root/"tshock";saved.mkdir()
                for addon,dll in (("base","Base"),("automation","Automation"),("house","House"),("anti-cheat","AntiCheat"),("world-preview","WorldPreview")):
                    if receiver and addon=="automation" and os.environ.get("AUTO2_PUSH"):continue
                    filename=dll+".dll"
                    shutil.copy2(base if addon=="base" else packages/addon/"plugin"/filename,gplugins/filename)
                    if receiver:
                        manifest=saved/"tsweb"/addon/"manifest.json"
                        manifest.parent.mkdir(parents=True,exist_ok=True)
                        digest=hashlib.sha256((gplugins/filename).read_bytes()).hexdigest()
                        release_hash=hashlib.sha256(f"{filename}:{digest}\n".encode()).hexdigest()
                        write_json(manifest,{"Name":addon,"Version":read(packages/addon/"package.json")["version"],
                                             "Dlls":[filename],"Hash":release_hash})
                ssc=read(source/"tshock"/"sscconfig.json");ssc["Settings"]["Enabled"]=True
                write_json(saved/"sscconfig.json",ssc)
                rest=free_port(); port=free_port(); token=secrets.token_hex(32)
                write_json(saved/"config.json",{"Settings":{"RestApiEnabled":True,"RestApiPort":rest,"ApplicationRestTokens":{token:{"Username":"Acceptance","UserGroupName":"superadmin"}}}})
                game_ports[sid]=port
                servers.append({"name":"生存 "+sid,"id":sid,"host":"127.0.0.1","port":rest,"token":token,"enabled":True,"protocol":"http"})
                profiles[sid]=root
            def launch(sid):
                root=profiles[sid]
                raw=servers[0 if sid=="A" else 1]
                args=[str(root/"TShock.Server.exe"),"-ip","127.0.0.1","-port",str(game_ports[sid]),"-world",str(root/"original.wld"),"-configpath",str(root/"tshock"),"-noupnp"]
                game[sid]=spawn(args,"game-"+sid+str(len(processes)),cwd=root,stdin=subprocess.PIPE,
                    env={**os.environ,"TSWEB_AUTOMATION_HOME":str(sandbox/"execution")})
            def live(sid,method="info",**body):
                raw=servers[0 if sid=="A" else 1]
                result=request("http://127.0.0.1:"+str(raw["port"])+"/data/automation/v2?token="+raw["token"],
                    {"method":method,"serverId":sid,**body})
                if not result.get("payload"):raise ValueError(str(result.get("problem","插件未加载")))
                return json.loads(result["payload"])
            def ready(sid):
                info=live(sid)
                facts=info["facts"]
                if not facts["ssc"]:raise ValueError("等待 SSC")
                for field in ("db","save","world"):
                    facts[field]=str(profiles[sid]/facts[field])
                return info
            for sid in profiles:launch(sid)
            def seed(sid):
                info=wait(lambda:ready(sid))
                save=Path(info["facts"]["save"])
                def tables_ready():
                    for name,table in [("HouseRegion.sqlite","HousingDistrict"),("AntiCheatLog.sqlite","CheatLog")]:
                        if not (save/name).exists():raise ValueError("等待业务插件")
                        with closing(sqlite3.connect(save/name)) as db:
                            if not db.execute("SELECT 1 FROM sqlite_master WHERE name=?",(table,)).fetchone():raise ValueError("等待建表")
                wait(tables_ready)
                with closing(sqlite3.connect(save/"HouseRegion.sqlite")) as db, db:
                    db.executemany("INSERT INTO HousingDistrict(Name,TopX,TopY,Width,Height,Author,WorldID) VALUES (?,1,1,20,20,'test',?)", [("current",str(info["facts"]["worldId"])),("other","99999")])
                with closing(sqlite3.connect(save/"AntiCheatLog.sqlite")) as db, db:
                    db.executemany("INSERT INTO CheatLog(Time,WorldId) VALUES ('test',?)",[(str(info["facts"]["worldId"]),),("99999",)])
            write_json(data/"servers"/"servers.json",{"servers":servers})
            # Neither server needs a panel-side binding.
            web_port=int(os.environ.get("TSWEB_TEST_PANEL_PORT") or free_port());url="http://127.0.0.1:"+str(web_port)
            env={**os.environ,"TSWEB_DATA_DIR":str(data),"TSWEB_PLUGINS_DIR":str(packages),"TSWEB_INCOMING_DIR":str(sandbox/"incoming"),"TSWEB_PORT":str(web_port)}
            panel_command=["node","--require",str(PLUGIN/"test"/"loopback.cjs"),"src/index.js"]
            panel=spawn(panel_command,"panel",cwd=ROOT,env=env,stdin=subprocess.PIPE)
            wait(lambda:request(url+"/api/auth/get-server-key"),30)
            user=request(url+"/api/auth/create-admin",{"username":"automation-test","password":secrets.token_urlsafe(24)})
            model=request(url+"/api/automation/workspace",token=user["token"],server="A")
            assert {"base.world","house.clear","anti-cheat.logs"} <= {a["id"] for a in model["actions"]},model
            assert len(model["servers"])==2
            def checkpoints(sid):
                return profiles[sid]/"tshock"/"tsweb"/"dimensions"/"local-checkpoints"
            def receipt(sid,local,unused=False):
                item=dict(serverId=sid,localId=local,accountId="fixture-"+str(local),
                          sessionId="old-session",fence=1,digest=None if unused else "a"*64)
                if unused:item["unused"]=True
                return item
            def check_receipts(sid, present):
                d=checkpoints(sid)
                for name,expected in [("97444.json",receipt(sid,97444)),("97444.json.unused",receipt(sid,97444,True)),
                                      ("97445.json",receipt(sid,97445))]:
                    if present:assert read(d/name)==expected
                    else:assert not (d/name).exists()
                assert (d/"keep.txt").read_text()=="untouched"
                assert not list(d.glob("*.reset-*"))
            for sid in profiles:
                wait(lambda:ready(sid))
                seed(sid)
                if os.environ.get("AUTO2_PUSH"):
                    installed=profiles[sid]/"ServerPlugins"/"tsweb"/"Automation.dll"
                    assert installed.read_bytes()==(packages/"automation/plugin/Automation.dll").read_bytes()
                    print("接收器自动下发核验通过",sid,flush=True)
                save = sandbox / ("game-" + sid) / "tshock"
                with closing(sqlite3.connect(save / "tshock.sqlite")) as db, db:
                    db.execute("INSERT INTO tsCharacter(Account,Health,MaxHealth) VALUES(97444,320,400)")
                d=checkpoints(sid)
                d.mkdir(parents=True,exist_ok=True)
                write_json(d/"97444.json",receipt(sid,97444))
                write_json(d/"97444.json.unused",receipt(sid,97444,True))
                write_json(d/"97445.json",receipt(sid,97445)) # orphan left after a manual wipe
                (d/"keep.txt").write_text("untouched")
                for folder in ("logs", "backups"):
                    (save / folder).mkdir(exist_ok=True)
                    (save / folder / "old-season.txt").write_text("prior-" + sid)
            def api(endpoint,body=None):
                return request(url+"/api/automation/"+endpoint,body,token=user["token"],server="A")
            def finish_job(op,timeout=280):
                def done():
                    job=next(j for j in api("workspace")["jobs"] if j["id"]==op)
                    if job["status"] in ("held","failed","expired"):
                        raise AssertionError((job["status"],job["error"],job["step"]))
                    if job["status"]!="completed":raise ValueError(job["step"])
                    return job
                return wait(done,timeout)
            def submit(kind,**data):
                plan=api("preview",{"kind":kind,"notice":0,**data})
                return api("submit",{"token":plan["token"]})["id"]
            def move(sid,name):
                oldroot=profiles[sid]
                facts=ready(sid)["facts"]
                proc=psutil.Process(facts["pid"])
                assert Path(proc.exe()).parent==oldroot and oldroot.parent==sandbox
                proc.terminate()
                proc.wait(15)
                target=sandbox/name
                oldroot.rename(target)
                profiles[sid]=target
                launch(sid)
                after=wait(lambda:ready(sid))["facts"]
                assert after["nonce"]!=facts["nonce"] and after["pid"]==game[sid].pid and after["worldId"]==facts["worldId"]
                assert not oldroot.exists()
                assert api("workspace")["servers"][0]["configured"]
                print("目录切换自动接管",oldroot.name,"->",name,"PID",facts["pid"],"->",after["pid"],flush=True)
            print("两服插件已就绪",flush=True)
            if os.environ.get("AUTO2_STALE"):
                before=ready("A")["facts"]["pid"]
                stale=submit("backup",notice=90)
                path=data/"automation"/("job-"+stale+".json")
                def reserved():
                    record=read(path)
                    if not record.get("countdownEnd"):raise ValueError("等待本服预留")
                wait(reserved,45)
                panel.terminate();panel.wait(10)
                # Simulate restart after writing the dispatch intent but
                # before TShock received the request. Only rewind test time.
                record=read(path)
                assert sandbox in path.resolve().parents and record["reserved"]==["A"]
                record.update(due=int(time.time()*1000)-120000,notice=0,maintenanceStarted=True)
                record.pop("countdownEnd")
                write_json(path,record)
                panel=spawn(panel_command,"panel-late",cwd=ROOT,env=env,stdin=subprocess.PIPE)
                def expired():
                    job=next(j for j in api("workspace")["jobs"] if j["id"]==stale)
                    if job["status"] in ("held","failed","completed"):raise AssertionError((job["status"],job["error"]))
                    if job["status"]!="expired":raise ValueError(job["step"])
                wait(expired,60)
                current=ready("A")
                assert current["facts"]["pid"]==before and current["phase"]=="cancelled"
                assert not current["facts"]["closed"] and not api("storage",{"action":"list"})["items"]
                print("模拟派发前崩溃的过期执行单，面板重启后释放预约，游戏 PID 不变且未停服",flush=True)
                if not os.environ.get("AUTO2_FOCUS"):return
            if os.environ.get("AUTO2_DAMAGE"):
                req=urllib.request.Request(url+"/api/automation/upload",data=new.read_bytes(),headers={"Authorization":"Bearer "+user["token"],"x-server-id":"A","Content-Type":"application/octet-stream"})
                sha=json.load(urllib.request.urlopen(req,timeout=90))["sha"]
                key=submit("reset",sha=sha,peers=["B"],actions=["base.characters","base.logs"],autoRestore=True)
                state=sandbox/"execution"/"v2"/hashlib.sha256(b"A").hexdigest()
                def backed():
                    op=read(state/"operation.json")
                    if op["phase"]!="backed":raise ValueError(op["phase"])
                wait(backed,180)
                copy=sandbox/"TSWebBackups"/("server-"+hashlib.sha256(b"A").hexdigest()[:32])/("backup-"+key)/"image"
                fixture=copy/"tshock"/"logs"/"old-season.txt"
                assert sandbox in fixture.resolve().parents and fixture.read_text()=="prior-A"
                fixture.write_text("test damage")
                def recovery():
                    job=next(j for j in api("workspace")["jobs"] if j["id"]==key)
                    if job["status"] in ("held","failed","completed"):raise AssertionError((job["status"],job["error"]))
                    if job["status"]!="restored":raise ValueError(job["step"])
                wait(recovery,300)
                for sid in profiles:
                    facts=ready(sid)["facts"]
                    assert not facts["closed"] and facts["worldId"]==world_info(old)["worldId"]
                    check_receipts(sid,True)
                    assert (profiles[sid]/"tshock"/"logs"/"old-season.txt").read_text()=="prior-"+sid
                    with closing(sqlite3.connect(facts["db"])) as db:
                        assert db.execute("SELECT Health FROM tsCharacter WHERE Account=97444").fetchone()==(320,)
                item=next(i for i in api("storage",{"action":"list"})["items"] if i["key"]==key)
                assert item["failed"] and not item["restorable"]
                print("联合备份后破坏 A 服快照，已在换图前拦截，两服保持原世界和原角色，协调重开通过",flush=True)
                return
            if os.environ.get("AUTO2_SCHEDULE"):
                # A disposable server of handover size. No production files,
                # bucket credentials or calls to a remote object store.
                mib=1024*1024
                root=profiles["A"]
                size=sum(p.stat().st_size for p in root.rglob("*") if p.is_file())
                payload=root/"transfer-fixture.bin"
                block=os.urandom(mib)
                digest=hashlib.sha256()
                with payload.open("xb") as handle:
                    for _ in range(max(1,800-size//mib)):
                        handle.write(block)
                        digest.update(block)
                def check_payload(file):
                    with file.open("rb") as handle:
                        assert hashlib.file_digest(handle,"sha256").digest()==digest.digest()
                def scheduled(kind,seconds,**extra):
                    plan=api("preview",{"kind":kind,"notice":3,**extra})
                    due=int(time.time()*1000)+seconds*1000
                    booked=api("submit",{"token":plan["token"],"due":due})
                    assert booked["status"]=="scheduled"
                    return booked["id"],due
                def intact():
                    facts=ready("A")["facts"]
                    assert facts["worldId"]==world_info(old)["worldId"] and not facts["closed"]
                    with closing(sqlite3.connect(facts["db"])) as db:
                        assert db.execute("PRAGMA quick_check").fetchone()==("ok",)
                        assert db.execute("SELECT Health FROM tsCharacter WHERE Account=97444").fetchone()==(320,)
                    check_payload(payload)
                    assert not (root/".tsweb-maintenance").exists()
                    return facts
                pid=intact()["pid"]
                cancelled,_=scheduled("backup",45)
                assert api("cancel",{"id":cancelled})["status"]=="cancelled"
                key,due=scheduled("backup",14)
                panel.terminate();panel.wait(10)
                panel=spawn(panel_command,"panel-rescheduled",cwd=ROOT,env=env,stdin=subprocess.PIPE)
                wait(lambda:api("workspace"),30)
                if time.time()*1000 < due:
                    assert ready("A")["facts"]["pid"]==pid
                done=finish_job(key,360)
                assert intact()["pid"]!=pid
                inventory=api("storage",{"action":"list"})
                assert len(inventory["items"])==1
                row=inventory["items"][0]
                assert row["key"]==key and row["created"]>=due+3000 and row["bytes"]>=800*mib
                check_payload(Path(row["path"])/"image"/payload.name)
                print("预约取消、面板重启、到点倒计时与大文件快照核验通过",round(row["bytes"]/mib,1),"MiB",row["files"],"文件，到期至任务完成",round((done["updated"]-due)/1000,1),"秒",flush=True)
                run_id=str(uuid.uuid4())
                start=time.monotonic()
                try:
                    export=live("A","cloud",action="start",key=key,run=run_id)
                    while export.get("pending"):
                        assert time.monotonic()-start<300
                        time.sleep(.75)
                        export=live("A","cloud",action="status",run=run_id)
                    assert export["files"]==row["files"] and export["bytes"]>payload.stat().st_size
                    assert len(export["sha256"])==64
                    print("真实游戏机在线导出、整包摘要与文件计数通过",round(export["bytes"]/mib,1),"MiB",round(time.monotonic()-start,1),"秒",flush=True)
                finally:
                    live("A","cloud",action="close",run=run_id)
                assert not list(Path(row["path"]).parent.glob(".upload-*.zip"))
                req=urllib.request.Request(url+"/api/automation/upload",data=new.read_bytes(),headers={"Authorization":"Bearer "+user["token"],"x-server-id":"A","Content-Type":"application/octet-stream"})
                sha=json.load(urllib.request.urlopen(req,timeout=90))["sha"]
                reset,due=scheduled("reset",8,sha=sha,actions=["base.characters","base.logs","base.backups","house.clear","anti-cheat.logs"],autoRestore=True)
                done=finish_job(reset,360)
                facts=ready("A")["facts"]
                assert not facts["closed"] and facts["worldId"]==world_info(new)["worldId"]
                with closing(sqlite3.connect(facts["db"])) as db:
                    assert db.execute("SELECT count(*) FROM tsCharacter").fetchone()==(0,)
                check_payload(payload)
                print("定时开档、换图、SSC 清理、重新开放通过，到期至任务完成",round((done["updated"]-due)/1000,1),"秒",flush=True)
                restore=submit("rollback",prior=key)
                finish_job(restore,360)
                intact()
                assert len(api("storage",{"action":"list"})["items"])==3
                print("大文件跨档还原、原世界、角色、数据库与完整性核验通过",flush=True)
                return
            if os.environ.get("AUTO2_FOCUS"):
                setting=api("storage",{"action":"inspect"})
                dest=sandbox/"跨目录备份"
                api("storage",{"action":"save","folder":str(dest),"revision":setting["revision"],"keep":0})
                key=submit("backup")
                state=sandbox/"execution"/"v2"/hashlib.sha256(b"A").hexdigest()
                def phase(*wanted):
                    op=read(state/"operation.json")
                    if op["phase"] not in wanted:raise ValueError(op["phase"])
                wait(lambda:phase("stopping","copying"))
                panel.terminate()
                panel.wait(10)
                wait(lambda:phase("open"),180)
                if os.name == "nt" and os.environ.get("AUTO2_CHECK_CONSOLE"):
                    # A short-lived helper starts detached and attaches to this
                    # fixture only. Attaching in the test runner would detach its own console.
                    exe = (profiles["A"] / "TShock.Server.exe").resolve()
                    pid, = [p.pid for p in psutil.process_iter(["exe"])
                            if p.info["exe"] and Path(p.info["exe"]).resolve() == exe]
                    check_console = """
import ctypes, sys
k = ctypes.WinDLL('kernel32', use_last_error=True)
u = ctypes.WinDLL('user32', use_last_error=True)
k.GetConsoleWindow.restype = ctypes.c_void_p
u.IsWindowVisible.argtypes = [ctypes.c_void_p]
k.FreeConsole()
if not k.AttachConsole(int(sys.argv[1])):
    sys.exit(2)
try:
    hwnd = k.GetConsoleWindow()
    if not hwnd or not u.IsWindowVisible(hwnd):
        sys.exit(3)
finally:
    k.FreeConsole()
"""
                    subprocess.run([sys.executable, "-c", check_console, str(pid)],
                                   creationflags=subprocess.CREATE_NO_WINDOW, check=True, timeout=10)
                    print("游戏服重启后控制台可见", flush=True)
                assert not (profiles["A"]/".tsweb-maintenance").exists()
                panel=spawn(panel_command,"panel-resumed",cwd=ROOT,env=env,stdin=subprocess.PIPE)
                finish_job(key)
                print("单服备份期间面板离线，游戏自主重启并核验，面板恢复后对账通过",flush=True)
                (state/"backup-index.json").rename(state/"saved-test-index.json")
                move("A","1213 空岛新目录")
                rows=api("storage",{"action":"list"})
                assert rows["folder"]==str(dest) and rows["items"][0]["key"]==key and rows["items"][0]["restorable"]
                api("storage",{"action":"verify","revision":rows["revision"],"key":key})
                print("丢失本地索引后从备份盘重建通过",flush=True)
                req=urllib.request.Request(url+"/api/automation/upload",data=new.read_bytes(),headers={"Authorization":"Bearer "+user["token"],"x-server-id":"A","Content-Type":"application/octet-stream"})
                sha=json.load(urllib.request.urlopen(req,timeout=90))["sha"]
                plan=api("preview",{"kind":"reset","notice":0,"sha":sha,"actions":["base.characters","base.logs","base.backups","house.clear","anti-cheat.logs"]})
                assert plan["targets"][0]["counts"]["dimensions.localCheckpoints"]==3
                check_receipts("A",True)
                reset=api("submit",{"token":plan["token"]})["id"]
                finish_job(reset)
                f=ready("A")["facts"]
                assert f["worldId"]==world_info(new)["worldId"]
                if world_info(new)["version"]==329:
                    assert world_info(Path(f["world"]))["version"]==326
                check_receipts("A",False)
                check_receipts("B",True)
                with closing(sqlite3.connect(f["db"])) as db:assert db.execute("SELECT COUNT(*) FROM tsCharacter").fetchone()[0]==0
                print("换目录后新世界、SSC 清理通过",flush=True)
                plan=api("preview",{"kind":"rollback","prior":key,"notice":0})
                restore=api("submit",{"token":plan["token"],"due":int(time.time()*1000)+40000})["id"]
                move("A","再次搬迁")
                finish_job(restore)
                f=ready("A")["facts"]
                assert f["worldId"]==world_info(old)["worldId"]
                assert Path(f["world"]).parent==profiles["A"] and not (sandbox/"game-A").exists()
                check_receipts("A",True)
                check_receipts("B",True)
                with closing(sqlite3.connect(f["db"])) as db:assert db.execute("SELECT Health FROM tsCharacter WHERE Account=97444").fetchone()==(320,)
                for folder in ("logs","backups"):assert (Path(f["save"])/folder/"old-season.txt").read_text()=="prior-A"
                for dbname,table in (("HouseRegion.sqlite","HousingDistrict"),("AntiCheatLog.sqlite","CheatLog")):
                    with closing(sqlite3.connect(Path(f["save"])/dbname)) as db:
                        assert db.execute("SELECT COUNT(*) FROM "+table+" WHERE WorldID=?",(str(f["worldId"]),)).fetchone()[0]==1
                print("旧目录备份还原至当前目录，原世界、SSC、日志、备份、房屋、反作弊库核验通过",flush=True)
                if os.environ.get("AUTO2_FAILURE"):
                    failure=submit("reset",sha=sha,actions=["base.characters"],autoRestore=True)
                    wait(lambda:phase("copying"))
                    # The only file we modify is the disposable upload in this test's sandbox.
                    artifact=state/(sha+".wld")
                    assert sandbox in artifact.parents
                    artifact.write_bytes(b"damaged test upload")
                    def reverted():
                        job=next(j for j in api("workspace")["jobs"] if j["id"]==failure)
                        if job["status"] in ("held","failed","completed"):raise AssertionError((job["status"],job["error"]))
                        if job["status"]!="restored":raise ValueError(job["step"])
                    wait(reverted,200)
                    assert ready("A")["facts"]["worldId"]==world_info(old)["worldId"]
                    check_receipts("A",True)
                    assert not (profiles["A"]/".tsweb-maintenance").exists()
                    print("停服后篡改测试地图触发摘要拦截，旧服自动恢复通过",flush=True)
                return
            payload={"folder":str(sandbox/"新赛季备份"),"url":url,"token":user["token"],"profile":str(sandbox/"chrome"),"world":str(new),"output":str(output)}
            subprocess.run(["node",str(PLUGIN/"test"/"browser.mjs")],input=json.dumps(payload).encode(),timeout=400,check=True,cwd=ROOT)
            for sid in profiles:
                info=ready(sid)["facts"]
                assert info["worldName"]==world_info(new)["worldName"]
                assert info["worldId"]==world_info(new)["worldId"]
                check_receipts(sid,False)
                with closing(sqlite3.connect(info["db"])) as db:
                    assert db.execute("SELECT COUNT(*) FROM tsCharacter").fetchone()[0] == 0
                for folder in ("logs", "backups"):
                    assert not (Path(info["save"]) / folder / "old-season.txt").exists()
                print("重开核验",sid,info["worldName"],info["worldId"],"SSC、日志和旧备份已清理",flush=True)
                for dbname,table in (("HouseRegion.sqlite","HousingDistrict"),("AntiCheatLog.sqlite","CheatLog")):
                    with closing(sqlite3.connect(Path(info["save"])/dbname)) as db:
                        assert db.execute("SELECT COUNT(*) FROM "+table+" WHERE WorldID='99999'").fetchone()[0]==1
                        assert db.execute("SELECT COUNT(*) FROM "+table+" WHERE WorldID=?",(str(world_info(old)["worldId"]),)).fetchone()[0]==0,(sid,table)
            def api(endpoint,body=None):
                return request(url+"/api/automation/"+endpoint,body,token=user["token"],server="A")
            completed=next(j for j in api("workspace")["jobs"] if j["kind"]=="reset" and j["status"]=="completed")
            job_id = completed["id"]
            location = api("storage", {"action": "inspect"})
            assert location["folder"] == str(sandbox/"新赛季备份"),location
            oldcopy = Path(location["path"]) / ("backup-"+job_id)
            assert (oldcopy/"image"/"original.wld").is_file()
            other = request(url+"/api/automation/storage", {"action":"inspect"}, token=user["token"], server="B")
            assert other["folder"]==str(sandbox/"TSWebBackups") and other["count"]==1
            capacity = api("storage", {"action":"capacity","folder":str(sandbox/"异地归档"),"revision":location["revision"]})
            assert capacity["migrationBytes"] > 0 and capacity["shortfall"] == 0
            target = api("storage", {"action":"save", "folder":str(sandbox/"异地归档"),"keep":1,
                                      "migrate":True,"revision":location["revision"]})
            assert target["moved"]==1 and not oldcopy.exists()
            moved = Path(target["path"]) / ("backup-"+job_id)
            assert (moved/"image"/"original.wld").is_file()
            print("面板指定目录、同盘默认、旧备份迁移通过",flush=True)
            preview=api("preview",{"kind":"rollback","prior":completed["id"],"notice":0})
            booked=api("submit",{"token":preview["token"],"due":int(time.time()*1000)+8000})
            panel.terminate();panel.wait(10)
            spawn(panel_command,"panel-restart",cwd=ROOT,env=env,stdin=subprocess.PIPE)
            def finished():
                job=next(j for j in api("workspace")["jobs"] if j["id"]==booked["id"])
                if job["status"] in ("held","failed","expired"):
                    raise AssertionError((job["status"],job["error"]))
                if job["status"]!="completed":raise ValueError(job["step"])
                return job
            wait(finished,240)
            assert not moved.exists()
            assert (Path(target["path"])/("backup-"+booked["id"])/"metadata.json").is_file()
            assert (Path(other["path"])/("backup-"+job_id)/"metadata.json").is_file()
            assert next(j for j in api("workspace")["jobs"] if j["id"]==job_id)["targets"][0]["removed"]
            print("恢复后按服保留策略通过",flush=True)
            for sid in profiles:
                info=ready(sid)["facts"]
                assert info["worldId"]==world_info(old)["worldId"]
                check_receipts(sid,True)
                with closing(sqlite3.connect(info["db"])) as db:
                    assert db.execute("SELECT Health FROM tsCharacter WHERE Account=97444").fetchone()==(320,)
                for folder in ("logs", "backups"):
                    assert (Path(info["save"]) / folder / "old-season.txt").read_text()=="prior-" + sid
                print("恢复核验",sid,info["worldName"],info["worldId"],"SSC、日志和旧备份已恢复",flush=True)
                for dbname,table in (("HouseRegion.sqlite","HousingDistrict"),("AntiCheatLog.sqlite","CheatLog")):
                    with closing(sqlite3.connect(Path(info["save"])/dbname)) as db:
                        assert db.execute("SELECT COUNT(*) FROM "+table+" WHERE WorldID=?",(str(info["worldId"]),)).fetchone()[0]==1
            print("真实面板、两服联合开档、面板重启后的预约恢复及业务库核验通过",flush=True)
            if os.environ.get("TSWEB_TEST_DELETE"):
                single=api("preview",{"kind":"backup","notice":0})
                booked=api("submit",{"token":single["token"]})
                wait(finished,240)
                inventory=api("storage",{"action":"list"})
                item=next(i for i in inventory["items"] if i["key"]==booked["id"])
                assert item["members"]==1 and item["restorable"] and Path(item["path"]).is_dir()
                assert api("storage",{"action":"delete","key":item["key"],"confirm":item["key"],
                    "revision":inventory["revision"]})["removed"]
                assert not Path(item["path"]).exists()
                assert not api("storage",{"action":"list"})["items"]
                assert next(j for j in api("workspace")["jobs"] if j["id"]==booked["id"])["targets"][0]["removed"]
                print("单服完整备份、确认删除、磁盘及执行记录同步通过",flush=True)
        except BaseException:
            for record in sandbox.glob("execution/v2/*/operation.json"):
                op=read(record)
                print("失败时状态",op.get("phase"),op.get("error"),op.get("goal"),flush=True)
            for log in sandbox.glob("*.log"):
                rows=log.read_text(encoding="utf8",errors="replace").splitlines()
                for line in [l for l in rows if any(s in l.lower() for s in ("automation","exception","error","失败","异常")) and not any(s in l.lower() for s in ("token","bearer","http:","password"))][-5:]:
                    print(log.name,line[:210],flush=True)
            raise
        finally:
            for p in reversed(processes):
                if p.poll() is None:p.terminate()
                p.wait(12)
            for proc in psutil.process_iter(["name","exe"]):
                if proc.info["name"] in ("TShock.Server.exe","Automation.Worker.exe") and proc.info["exe"] and sandbox in Path(proc.info["exe"]).parents:
                    try:
                        proc.terminate()
                        proc.wait(15)
                    except psutil.NoSuchProcess:pass
            for h in handles:h.close()
            time.sleep(.5)


if __name__=="__main__":
    args=[Path(x).resolve() for x in sys.argv[1:]]
    run(*args)
