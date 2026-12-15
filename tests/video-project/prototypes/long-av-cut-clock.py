#!/usr/bin/env python3
"""Isolated AAC/AVC cut-clock proof for the synthetic 66-second CFR fixture."""
import array
import json
import subprocess as sp
import sys
import tempfile
from pathlib import Path

if len(sys.argv) != 2:
    raise SystemExit("usage: long-av-cut-clock.py <66s-cfr-avc.mp4>")
src = Path(sys.argv[1]).resolve(strict=True)
scratch = tempfile.TemporaryDirectory(prefix="renegade-long-av-proof-")
root = Path(scratch.name)
master = root / "aligned-av-master.mp4"
out = root / "near-eof-av-cut.mp4"

start,end=1919,1979
first,second=start+8,start+38
def call(*args):
    return sp.check_output(args, timeout=90)
ff=('ffmpeg','-v','error','-y','-nostdin')
expr=f'if(between(n,{first*1600},{first*1600+4799}),0.6*sin(2*PI*440*t),if(between(n,{second*1600},{second*1600+4799}),0.6*sin(2*PI*880*t),0))'
call(*ff,'-i',str(src),'-f','lavfi','-i',f"aevalsrc='{expr}':s=48000:d=66",'-map','0:v:0','-map','1:a:0','-c:v','copy','-c:a','aac','-ar','48000',str(master))
call(*ff,'-threads','2','-i',str(master),'-map','0:v:0','-map','0:a:0','-vf',f'trim=start_frame={start}:end_frame={end},settb=1/30,setpts=N','-af',f'aresample=48000:first_pts=0,atrim=start_sample={start*1600}:end_sample={end*1600},asetpts=N/SR/TB','-c:v','libx264','-threads:v','2','-c:a','aac','-ar','48000','-r','30','-fps_mode','cfr','-movie_timescale','48000',str(out))
a=array.array('h',call(*ff,'-i',str(out),'-map','0:a:0','-f','s16le','pipe:1'))
v=call(*ff,'-threads','2','-i',str(out),'-an','-vf','crop=96:20:0:0,format=gray','-filter_threads','1','-threads','1','-fps_mode','passthrough','-f','rawvideo','pipe:1')
assert len(v)==60*1920
for f in range(60):
    marker=sum((1<<b) for b in range(12) if v[f*1920+10*96+b*8+4]>128)
    assert marker==start+f,(f,marker)
def onsets(xs):
    return [i for i in range(0,len(xs)-192,192) if sum(x*x for x in xs[i:i+192])>192*3000**2]
bins=onsets(a)
runs=[bins[0]]+[b for x,b in zip(bins,bins[1:]) if b-x>192]
assert len(runs)==2 and all(abs(x-y)<=192 for x,y in zip(runs,[8*1600,38*1600])),runs
probe=json.loads(call('ffprobe','-v','error','-show_entries','stream=codec_type,start_pts,duration_ts,time_base','-of','json',str(out)))
sound=[x for x in probe['streams'] if x['codec_type']=='audio'][0]
assert sound['duration_ts']==96000 and sound['start_pts']==0 and sound['time_base']=='1/48000',sound
print(json.dumps({'matchedFrameIds':60,'expectedAudioSamples':[12800,60800],'detectedAudioSampleBins':runs,'durationSamples':sound['duration_ts']}))
