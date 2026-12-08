import os, json, numpy as np
from PIL import Image
PETS='/Users/shark/develop/ClassAnimal/public/pets'
def m(id_,lv):
    p=f'{PETS}/{id_}/lv{lv}.png'
    if not os.path.exists(p): return None
    im=Image.open(p).convert('RGBA'); a=np.asarray(im).astype(np.float32)
    al=a[...,3]; mask=al>20
    if mask.sum()<100: return dict(fill=0,detail=0,color=0)
    ys,xs=np.where(mask); h,w=al.shape
    box=a[int(ys.min()):ys.max()+1,int(xs.min()):xs.max()+1]
    bm=mask[int(ys.min()):ys.max()+1,int(xs.min()):xs.max()+1]
    fill=bm.mean()
    # composite over white, downscale 128
    rgb=box[...,:3]* (box[...,3:4]/255) + 255*(1-box[...,3:4]/255)
    small=np.array(Image.fromarray(rgb.astype('uint8')).resize((128,128))).astype(np.float32)
    gray=small.mean(-1)
    lap=4*gray[1:-1,1:-1]-gray[:-2,1:-1]-gray[2:,1:-1]-gray[1:-1,:-2]-gray[1:-1,2:]
    detail=lap.var()
    hsv=np.array(Image.fromarray(rgb.astype('uint8')).resize((64,64)).convert('HSV')).astype(np.float32)
    color=float(((hsv[...,1]>60)&(hsv[...,2]>40)).mean())*np.sqrt(len(np.unique((hsv[...,0]//16).astype('uint8'))))
    # mask IoU vs lv1 for evolution shape change
    return dict(fill=float(fill),detail=float(detail),color=float(color),mask=mask,
                bbox=float(bm.sum()/(al.shape[0]*al.shape[1])))
def diff(a,b):
    # alpha-crop, normalize 128, mean abs diff over composited
    def crop(x):
        al=x[...,3]; m_=al>20; ys,xs=np.where(m_)
        c=x[int(ys.min()):ys.max()+1,int(xs.min()):xs.max()+1]
        r=np.array(Image.fromarray(c.astype('uint8')).resize((96,96))).astype(np.float32)
        return r[...,:3]*(r[...,3:4]/255)+255*(1-r[...,3:4]/255)
    return float(np.abs(crop(a)-crop(b)).mean())
ids=sorted([d for d in os.listdir(PETS) if not d.startswith('_') and os.path.isdir(f'{PETS}/{d}')])
rows={}
for id_ in ids:
    ms=[m(id_,i) for i in range(1,9)]
    if any(x is None for x in ms): rows[id_]=dict(broken=True); continue
    masks=[x['mask'] for x in ms]
    inter=(masks[0]&masks[7]).sum(); uni=(masks[0]|masks[7]).sum()
    evo=diff(np.asarray(Image.open(f'{PETS}/{id_}/lv1.png').convert('RGBA')),np.asarray(Image.open(f'{PETS}/{id_}/lv8.png').convert('RGBA')))
    rows[id_]=dict(fill=np.mean([x['bbox'] for x in ms]),detail=np.mean([x['detail'] for x in ms]),
                   color=np.mean([x['color'] for x in ms]),evo=evo,iou=inter/max(uni,1))
import pickle; pickle.dump(rows,open('/tmp/pet_rows.pkl','wb'))
f=np.array([r['fill'] for r in rows.values() if not r.get('broken')])
print('fill 分布分位:', *np.percentile(f,[10,25,50,75,90]).round(3))
