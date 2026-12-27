"""Which small vision AI can count the parts of a 3D model from pictures? Correct and wrong objects, asked in three ways."""
from ask import *
OBJ={"model":("boar figure","tail",1,2),"one":("boar figure","tail",1,1),"chair4":("chair","leg",4,4),"chair5":("chair","leg",4,5),"chair3":("chair","leg",4,3),"car4":("toy car","wheel",4,4),"car5":("toy car","wheel",4,5),"mug1":("mug","handle",1,1),"mug2":("mug","handle",1,2)}
A=["0","45","90","135","180","225","270","315","30b","210b"]
def num(o,k="count"):
    m=re.search(r'"%s"\s*:\s*(\d+)'%k,o); return int(m[1]) if m else None
print("FACTS",*ask(["picture.webp"],FACTS),flush=True)
for mode in ("grey","tex"):
    for m,(name,part,want,real) in OBJ.items():
        if mode=="tex" and m not in("model","one","car5","car4"): continue
        P=lambda a:f"v/{m}_{mode}_{a}.jpg"
        per=[num(ask([P(a)],f'One view of a 3D model of a {name}. Count only the {part}s you can really see in this picture; look everywhere, high and low. JSON only: {{"count": number}}',40)[0]) for a in A]
        six=[P(a) for a in ("0","90","180","270","30b","210b")]
        s,t=ask(six,f'These 6 pictures show the SAME single 3D model of a {name} from different sides: front, right, back, left, and two from below. How many {part}s does this one object have in total? JSON only: {{"count": number}}',60)
        d,t2=ask(six,f'These 6 pictures show the SAME single 3D model of a {name} from different sides. A correct one has exactly {want} {part}{"s" if want>1 else ""}. Inspect every picture. First describe each {part} you find and where it is, then finish with JSON: {{"count": number of different {part}s, "correct": true or false}}',500)
        print(json.dumps(dict(mode=mode,obj=m,part=part,normal=want,real=real,per_view=per,max=max([x for x in per if x is not None],default=None),six=num(s),reason=num(d),sec=[t,t2],text=d[-700:])),flush=True)
