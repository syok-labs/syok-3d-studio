import base64,io,json,re,sys,time,urllib.request
from PIL import Image
URL="http://127.0.0.1:8093/v1/chat/completions"
def pic(p,s=640):
    im=Image.open(p); 
    if im.mode!='RGB': im=im.convert('RGBA'); bg=Image.new('RGBA',im.size,(242,242,242,255)); bg.alpha_composite(im); im=bg.convert('RGB')
    im.thumbnail((s,s)); b=io.BytesIO(); im.save(b,'JPEG',quality=92); return {"type":"image_url","image_url":{"url":"data:image/jpeg;base64,"+base64.b64encode(b.getvalue()).decode()}}
def ask(pics,text,n=300,s=640):
    t=time.time(); r=urllib.request.Request(URL,json.dumps({"messages":[{"role":"user","content":[*[pic(p,s) for p in pics],{"type":"text","text":text}]}],"temperature":0,"max_tokens":n,"chat_template_kwargs":{"enable_thinking":False}}).encode(),{"Content-Type":"application/json"})
    o=json.load(urllib.request.urlopen(r,timeout=900))["choices"][0]["message"]["content"]; return o,round(time.time()-t)
FACTS='''Look at this photo of one object that will be rebuilt in 3D. Answer with JSON only:
{"name": short name, "parts": [{"name": singular part name, "count": how many the WHOLE object has, including ones hidden from this side}], "unusual": [things in the photo that differ from a normal one of its kind], "glows": [parts that give off light]}
List 4 to 8 clearly separate, countable outer parts (for example legs, ears, tail, wheels, wings, handles). Use what the photo shows; for hidden parts use what such an object normally has.'''
