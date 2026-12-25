import subprocess,collections,hashlib,json,tempfile,os,sys
from concurrent.futures import ThreadPoolExecutor
d=tempfile.mkdtemp()
def data(i):
    b=b"";k=0
    while len(b)<2048: b+=hashlib.sha256(f"{i}:{k}".encode()).digest();k+=1
    return b
def f(i):
    p=f"{d}/{i}.mp4";open(p,"wb").write(data(i))
    r=subprocess.run(["ffprobe","-v","error","-print_format","json","-show_format","-show_streams",p],capture_output=True,text=True);os.unlink(p)
    if r.returncode: return i,"error "+r.stderr.strip().split(": ")[-1][:50]
    j=json.loads(r.stdout);return i,f"{j['format']['format_name']} streams={[s['codec_type'] for s in j.get('streams',[])]}"
c=collections.defaultdict(list)
with ThreadPoolExecutor(4) as e:
    for i,k in e.map(f,range(int(sys.argv[1]))): c[k].append(i)
for k,v in sorted(c.items(),key=lambda z:-len(z[1])): print(len(v),k,v[:4])
