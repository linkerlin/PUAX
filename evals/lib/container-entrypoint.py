import json
import os
import shutil
import stat
import subprocess
import sys

INPUT, WORK, OUTPUT = sys.argv[1:4]
COMMAND = sys.argv[4:]
WORK_LIMIT = 64 * 1024 * 1024


def prepare_input():
    shutil.copytree(INPUT, WORK, dirs_exist_ok=True, symlinks=True)
    for root, directories, files in os.walk(WORK):
        os.chmod(root, 0o777)
        for name in directories:
            os.chmod(os.path.join(root, name), 0o777)
        for name in files:
            path = os.path.join(root, name)
            if not os.path.islink(path):
                os.chmod(path, 0o666)


def demote():
    import ctypes
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.unshare(0x00020000) != 0:
        raise OSError(ctypes.get_errno(), "unable to create task mount namespace")
    if libc.mount(b"tmpfs", b"/output", b"tmpfs", 14, b"size=4096,mode=000") != 0:
        raise OSError(ctypes.get_errno(), "unable to mask host output from task")
    os.setgroups([])
    os.setgid(65532)
    os.setuid(65532)


def checked_files():
    total = 0
    for root, directories, files in os.walk(WORK, followlinks=False):
        for name in directories + files:
            path = os.path.join(root, name)
            if os.path.islink(path) or not (os.path.isdir(path) or os.path.isfile(path)):
                raise RuntimeError(f"unsupported output artifact: {path}")
        for name in files:
            path = os.path.join(root, name)
            mode = os.lstat(path).st_mode
            if not stat.S_ISREG(mode):
                raise RuntimeError(f"non-regular output artifact: {path}")
            total += os.lstat(path).st_size
            if total > WORK_LIMIT:
                raise RuntimeError("workspace output quota exceeded")
    return total


def export_output():
    total = checked_files()
    for root, directories, files in os.walk(WORK):
        relative = os.path.relpath(root, WORK)
        target_root = OUTPUT if relative == "." else os.path.join(OUTPUT, relative)
        os.makedirs(target_root, exist_ok=True)
        for name in files:
            source = os.path.join(root, name)
            target = os.path.join(target_root, name)
            shutil.copyfile(source, target)
    return total


prepare_input()
child = subprocess.Popen(COMMAND, cwd=WORK, preexec_fn=demote)
exit_code = child.wait()
try:
    bytes_written = export_output()
    control = {"spec": "puax-container-control/v1", "status": "exported", "bytes": bytes_written, "quota": WORK_LIMIT}
    print(json.dumps({"puax_workspace_bytes": bytes_written, "puax_workspace_quota": WORK_LIMIT}), file=sys.stderr)
except Exception as error:
    control = {"spec": "puax-container-control/v1", "status": "error", "error": str(error)}
    print(f"PUAX_WORKSPACE_EXPORT_ERROR: {error}", file=sys.stderr)
with open(os.path.join(OUTPUT, "control.json"), "w", encoding="utf-8") as control_file:
    json.dump(control, control_file)
if control["status"] == "error":
    sys.exit(90)
sys.exit(exit_code)
