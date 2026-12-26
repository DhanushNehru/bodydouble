"""Start-up time, idle memory, fork time and size. usage: python3 tests/measure.py PROGRAM"""
import os, socket, statistics as st, subprocess, sys, time, urllib.request as u
exe = sys.argv[1]
def start():
    t = time.perf_counter()
    p = subprocess.Popen([exe, "--port", "4700", "--mail-port", "4701"], stdout=subprocess.PIPE)
    while True:
        try: s = socket.create_connection(("127.0.0.1", 4700)); break
        except OSError: time.sleep(0.0002)
    s.sendall(b"PING\r\n"); assert s.recv(99) == b"+PONG\r\n"
    return (time.perf_counter() - t) * 1000, p, s
runs = []
for i in range(30):
    ms, p, s = start(); runs.append(ms); p.kill(); p.wait(); s.close()
_, p, s = start()
time.sleep(0.3)
rss = int(subprocess.check_output(["ps", "-o", "rss=", "-p", str(p.pid)])) / 1024
def cmd(*a): s.sendall(b"*%d\r\n" % len(a) + b"".join(b"$%d\r\n%s\r\n" % (len(x), x) for x in a)); return s.recv(9999)
cmd(b"AUTH", b"seed")
for i in range(1000): cmd(b"SET", b"key:%d" % i, b"v" * 100)
import http.client
h = http.client.HTTPConnection("127.0.0.1", 4700); forks = []
for i in range(200):
    t = time.perf_counter(); h.request("POST", "/_/worlds/seed/fork?to=f%d" % i); r = h.getresponse(); r.read(); assert r.status == 200
    forks.append((time.perf_counter() - t) * 1000)
p.kill()
print(f"size            {os.path.getsize(exe)/1e6:.2f} MB")
print(f"start to PONG   {st.median(runs):.1f} ms median of 30 (process launch included)")
print(f"idle memory     {rss:.1f} MB")
print(f"fork 1000 keys  {st.median(forks):.2f} ms median of 200")
