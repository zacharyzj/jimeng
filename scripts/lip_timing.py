"""CPU-only speech timing check. Uses the existing local sync environment.
Never change the audio clock, infer words or render a second pass on an edited take.
"""
import sys
import json
import math

import numpy as np
import av
import cv2

from musetalk import encode, job_paths, measure, read_voice, open_video, MODELS, JobError

cv2.setNumThreads(2)


def rms_track(samples, count, fps):
    # Remove DC and rumble, then measure the syllabic envelope at each video frame.
    band = cv2.GaussianBlur(samples[:, None], (1, 9), 1.5) - cv2.GaussianBlur(samples[:, None], (1, 101), 24)
    energy = np.r_[0., np.cumsum(band.ravel().astype(float) ** 2)]
    breaks = np.minimum(len(samples), np.rint(np.arange(count + 1) * 24000 / fps).astype(int))
    levels = np.sqrt(np.diff(energy[breaks]) / np.maximum(1, np.diff(breaks)))
    peak = np.percentile(levels, 98)
    if peak < .001:
        return np.zeros(count)
    floor = max(.001, peak * .042)
    return np.clip((levels - floor) / peak, 0, 1) ** .63


def alignment(lips, voice, fps):
    # Positive lag means the visible jaw opens AFTER the speech. Compare identical
    # visible time windows and ignore holes rather than joining unrelated segments.
    n = len(voice)
    valid = np.isfinite(lips)
    if valid.sum() < max(10, n * .55, fps * .42):
        return None
    spread = np.percentile(lips[valid], 95) - np.percentile(lips[valid], 5)
    if spread < .031 or np.std(voice[valid]) < .105 or (voice[valid] > .12).sum() < fps * .16:
        return None
    window = min(int(fps * .3), n // 4)

    def score(shift):
        ix = np.arange(max(0, -shift), min(n, n-shift))
        ix = ix[valid[ix+shift]]
        if len(ix) < max(8, valid.sum() * .58):
            return -1.
        x, y = lips[ix+shift], voice[ix]
        x, y = x-x.mean(), y-y.mean()
        return float(x @ y / max(1.e-8, np.linalg.norm(x)*np.linalg.norm(y)))

    values = [(score(k), k) for k in range(-window, window+1)]
    best, lag = max(values, key=lambda p: p[0] - .012*abs(p[1]))
    return dict(score=round(score(0), 3), best=round(best, 3), frames=int(valid.sum()),
                lagMs=round(lag*1000/fps), shift=lag)


def flow(prev, gray, pos):
    # Track texture around the upper jaw. Reject movement inconsistent with the cheeks.
    x, y, w = pos
    xy = np.array([(x+w*a, y+w*b) for a in (-.64, -.34, 0, .34, .64)
                   for b in (-.49, -.26, .02) if abs(a) > .5 or b < 0], np.float32)
    options = dict(winSize=(25, 25), maxLevel=3)
    p, ok, err = cv2.calcOpticalFlowPyrLK(prev, gray, xy, None, **options)
    good = (ok.ravel() > 0) & (err.ravel() < 29)
    if good.sum() < 4:
        return None
    motion = p[good]-xy[good]
    change = np.median(motion, axis=0)
    if np.median(np.linalg.norm(motion-change, axis=1)) > w*.11 or np.linalg.norm(change) > w*.83:
        return None
    return x+float(change[0]), y+float(change[1]), w


def locate(detector, image, hint):
    if detector is None:
        return None
    _, rows = detector.detect(image)
    if rows is None or (hint is None and len(rows) != 1):
        return None
    candidates = []
    for row in rows:
        left, right = row[10:12], row[12:14]
        x, y = (left+right) / 2
        w = np.linalg.norm(left-right)
        if w < 11 or abs(left[1]-right[1]) > .35*w:
            continue
        if hint is None or (math.hypot(x-hint[0], y-hint[1]) < max(hint[2], w)*.85):
            candidates.append((float(x),float(y),float(w)))
    return candidates[0] if len(candidates)==1 else None


def opening(img, seed, cartoon):
    # Confirm an actual, centred lip boundary. Weak landmarks are evidence of
    # uncertainty, never a request to draw a mouth on an arbitrary image.
    x,y,w = seed
    if w < 16 or x-.67*w<0 or y-.57*w<0 or x+.67*w>=img.shape[1] or y+.68*w>=img.shape[0]:
        return None
    box = cv2.getRectSubPix(img, (round(1.34*w), round(1.24*w)), (float(x),float(y)))
    patch=cv2.resize(box,(134,124),interpolation=cv2.INTER_AREA)
    gray=cv2.GaussianBlur(cv2.cvtColor(patch,cv2.COLOR_BGR2GRAY),(5,5),1.1)
    base=float(np.percentile(gray[15:112,10:124],77))
    if base<47:
        return None
    level=min(114,base*.58) if cartoon else base*.65
    mask=cv2.morphologyEx((gray<level).astype('uint8'),cv2.MORPH_CLOSE,np.ones((5,6),'u1'))
    contours,_=cv2.findContours(mask,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)
    candidates=[]
    for contour in contours:
        a,b,dx,dy=cv2.boundingRect(contour)
        if not (31<=dx<=127 and 3<=dy<109 and 2<=a and a+dx<133 and b>1 and b+dy<122):
            continue
        distance=math.hypot(a+dx/2-67,b+dy/2-62)
        if distance>27 or dy>dx*1.18 or cv2.contourArea(contour)<dx*dy*.27:
            continue
        candidates.append((distance,contour))
    if not candidates:
        if cartoon:
            # In animation a tall vowel or a prop touching the chin can join
            # the lip contour to the border. Isolate the dark cavity for
            # measurement only. Never warp this ambiguous boundary.
            dark=cv2.morphologyEx((gray<min(68,base*.42)).astype('uint8'),
                                  cv2.MORPH_OPEN,np.ones((5,5),'u1'))
            inner,_=cv2.findContours(dark,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)
            cavities=[]
            for c in inner:
                a,b,dx,dy=cv2.boundingRect(c)
                if (26<=dx<=119 and 11<=dy<=115 and dy<=dx*1.85
                        and 2<=a and a+dx<133 and b>1 and b+dy<122
                        and math.hypot(a+dx/2-67,b+dy/2-62)<26
                        and cv2.contourArea(c)>=dx*dy*.38):
                    cavities.append(dy/100)
            if len(cavities)==1:
                return cavities[0], None
            if dark[46:78,44:90].mean()>.37:
                return None
        # A closed, visible seam can be measured but is not eligible for opening.
        row=gray[46:78,44:90].astype(float)
        if np.percentile(row,90)-np.percentile(row,5)<20:
            return None
        return (0., None)
    contour=min(candidates,key=lambda q:q[0])[1]
    fill=np.zeros_like(mask)
    cv2.drawContours(fill,[contour],0,1,-1)
    a,b,dx,dy=cv2.boundingRect(contour)
    top=fill.argmax(0)
    bot=123-fill[::-1].argmax(0)
    ix=np.arange(a,a+dx)
    valid=ix[bot[ix]>top[ix]]
    if len(valid)<dx*.62:
        return None
    def curve(z):
        knots=np.interp(ix,valid,z[valid])
        return cv2.GaussianBlur(knots[None,:],(7,1),1.4).ravel()
    upper,lower=curve(top),curve(bot)
    if cartoon:
        # The pink tongue, gum and two bright teeth may break the dark contour.
        # Reconstruct the exterior jaw arc, never fit a boundary through teeth.
        hull=np.zeros_like(mask)
        cv2.fillConvexPoly(hull,cv2.convexHull(contour),1)
        arc=123-hull[::-1].argmax(0)[ix]
        lower=np.maximum(lower,arc)
        if dy>dx*.47:
            lower=cv2.GaussianBlur(lower[None,:],(11,1),2.9).ravel()
            lower=np.maximum(lower, np.percentile(lower,78)-.15*dx*((ix-a-dx*.5)/(.5*dx))**4)
    gap=float(np.median((lower-upper)[int(.29*dx):int(.71*dx)])/100)
    box=(x+(a-67)*w/100,y-62*w/100,w/100,upper,lower,curve(bot))
    return gap,box


def adjust(img, box, ratio,cartoon):
    # Inverse-project the hinge movement in the tracked aperture. Both cheeks,
    # nose, head movement and the rest of the frame stay on their original clock.
    x,y,s,top,bot,dark_bottom=box
    width=len(top)*s
    extra=.215*width if cartoon and ratio<1 else 0
    left=max(0,math.floor(x-extra))
    right=min(img.shape[1],math.ceil(x+width+extra))
    low=max(0,math.floor(y+top.min()*s-.29*width))
    high=min(img.shape[0],math.ceil(y+bot.max()*s+.54*width))
    yy,xx=np.mgrid[low:high,left:right].astype('f')
    columns=(np.arange(left,right)-x)/s
    u=np.interp(columns,np.arange(len(top)),top)*s+y
    b=np.interp(columns,np.arange(len(top)),bot)*s+y
    gap=np.maximum(b-u,1)
    weight=np.clip((.5-np.abs((columns+.5)/len(top)-.5))*7,0,1)
    weight=weight*weight*(3-2*weight)
    if cartoon and ratio<1:
        weight=np.ones_like(weight)
    change=(ratio-1)*gap*weight
    t=u-np.clip(change*.23,-.082*width,.065*width)
    if cartoon and ratio<1:
        # Gently ease the lip corners inwards at closure.
        smooth=cv2.GaussianBlur(t[None,:],(0,1),max(1,width*.044)).ravel()
        t=t*ratio+smooth*(1-ratio)
    h=t+gap+change
    if cartoon and ratio<1:
        # The two corners follow the top lip. Pull the visible tongue behind
        # them as the mouth closes, rather than leaving vertical streaks.
        dist=np.abs((columns+.5)/len(top)-.5)
        arc=np.minimum((dist/.51)**4,1)
        h=t+np.maximum(1.,(h-t)*(1-.84*arc*(1-ratio)))
    # Monotonic motion across the chin, with a short falloff to protect props.
    def roll(distance,extent):
        q=np.clip(distance/extent,0,1)
        return 1-q*q*(3-2*q)
    expand=roll(t-yy,.235*width+1.65*np.abs(t-u))
    retract=roll(yy-h,.27*width+1.68*np.abs(h-b))
    sy=np.where(yy<t,yy+(u-t)*expand,
                np.where(yy>h,yy+(b-h)*retract,u+gap*(yy-t)/np.maximum(.6,h-t)))
    if cartoon and ratio<1:
        # Keep any objects behind the bottom row out of the compressed cavity.
        inside=np.interp(columns,np.arange(len(top)),dark_bottom)*s+y
        margin=np.clip((1-ratio)*2,0,1)
        sy=np.where((yy>=t)&(yy<h),np.minimum(sy,inside-margin*.052*width),sy)
    patch=cv2.remap(img,xx,sy.astype('f'),cv2.INTER_CUBIC,borderMode=cv2.BORDER_REPLICATE)
    blend=roll(np.maximum(low+.064*width-yy,yy-high+.064*width),.064*width)[...,None]
    old=img[low:high,left:right]
    if ratio < 1:
        # Occlusion by a prop is common. Never draw pixels from below the lower
        # edge up into the face. Use nearby facial texture for the newly covered area.
        q=np.clip((xx-x)/width,0,1)
        side_y=(np.median(u)+np.minimum(yy-np.median(u),width*.51)*.73).astype('f')
        left_x=x-width*(.115+.095*q)
        right_x=x+width*(1.21-.095*q)
        skin_l=cv2.remap(img,left_x,side_y,cv2.INTER_LINEAR,borderMode=cv2.BORDER_REFLECT_101)
        skin_r=cv2.remap(img,right_x,side_y,cv2.INTER_LINEAR,borderMode=cv2.BORDER_REFLECT_101)
        mix=(q*q*(3-2*q))[...,None]
        skin=skin_l*(1-mix)+skin_r*mix
        shadow=1-.26*np.exp(-np.maximum(0,yy-h)*14/width)
        cover=1-roll(yy-h,.034*width)
        if cartoon:
            # Extend over the pink lower lip and stop on the strong colour
            # boundary of a foreground object. Hold the object pixels fixed.
            b0,g0,r0=old.astype('f').transpose(2,0,1)
            foreground=((g0-b0>41)&(r0-b0>90))|(g0-r0>24)
            level=np.percentile(b,84)
            lower_edge=roll(yy-level-.19*width,.19*width)
            hold=foreground&(yy>level-.17*width)
            if np.max(hold.sum(axis=1))>width*.12:
                # A continuous edge across multiple columns usually belongs
                # to a prop. Protect everything beneath it, including shadows.
                # Extend the edge through shadows and neighbouring saturated
                # colours, preserving the object's outline across both cheeks.
                red=(r0-b0>108)&(r0-g0>57)&(g0<90)&(yy>=level+.08*width)
                hold|=red
                limit=level-low+width*.15
                rim=np.minimum(np.where(hold.any(0),hold.argmax(0),limit),limit)
                rim=cv2.GaussianBlur(rim.astype('f')[None,:],(0,1),max(1,.022*width)).ravel()
                lower_edge*=roll(yy-low-rim+.034*width,.049*width)
                lower_edge*=1-cv2.GaussianBlur(hold.astype('f'),(3,3),.74)
            edge_dist=abs((xx-x)/width-.5)
            cross=roll(edge_dist-.498,.172)
            blur=cv2.GaussianBlur(skin,(0,0),max(1,width*.024))
            # Remove a second lower lip as the corners retract, feathering into
            # the surrounding fur. Cover only pixels below the new closure.
            surface=cv2.GaussianBlur(h[None,:],(0,1),max(1,.041*width)).ravel()
            surface=np.minimum(surface,h+.012*width)
            cover=cross*(1-roll(yy-surface+.011*width,.034*width))
            contact=1-.34*np.exp(-np.maximum(0,yy-surface)*12/width)
            keep=roll(edge_dist-.443,.067)*roll(yy-surface,.03*width)
            patch=patch*keep[...,None]+old*(1-keep[...,None])
            coat=blur*contact[...,None]
            patch=patch*(1-cover[...,None])+coat*cover[...,None]
            blend*=lower_edge[...,None]*min(1.,(1-ratio)*7)
        else:
            patch=patch*(1-cover[...,None])+skin*(shadow*cover)[...,None]
            blend*=roll(yy-b+1,.031*width)[...,None]
    else:
        blend*=roll(yy-h,.145*width)[...,None]
    old[:]=np.rint(patch*blend+old*(1-blend)).astype('u1')


def frames(video):
    with open_video(video) as src:
        stream=src.streams.video[0]
        stream.thread_type='AUTO'
        stream.thread_count=4
        for f in src.decode(video=0):
            yield f


def held_after_voice(lips, voice, fps):
    """Detect a sustained open jaw immediately after a line, even in a long
    quiet shot. Missing measurements and a later reaction do not count."""
    active = np.flatnonzero(voice >= .08)
    if len(active) < max(3, math.ceil(.15 * fps)):
        return False
    cut = int(active[-1]) + 1
    span = max(5, math.ceil(.40 * fps))
    if cut + span > len(lips):
        return False
    tail = lips[cut:cut + span]
    recent = lips[max(0, cut - math.ceil(.20 * fps)):cut]
    # Require a real closing pose elsewhere. A permanently dark spot may
    # be a nose or a prop and must never be used for mouth correction.
    return bool(np.count_nonzero(tail > .19) >= math.ceil(.8 * span)
                and np.count_nonzero(recent > .19) >= 2
                and np.count_nonzero(lips < .07) >= 3)


def speech_error(lips, voice, fps, offset=0):
    """Reject a whole missing beat or held jaw. Small shifts use alignment().

    Require both a closed pose and a measured opening during speech on this
    very track. Missing samples, a fixed landmark and a cut to a listener
    must not trigger a second generation on their own.
    """
    active=np.flatnonzero(voice>=.08)
    if (not len(active) or np.isfinite(lips).mean()<.72
            or np.count_nonzero(lips<.07)<max(3,math.ceil(fps*.10))
            or np.count_nonzero(lips[active]>.17)<max(3,math.ceil(fps*.13))):
        return
    beats=np.split(active,np.flatnonzero(np.diff(active)>1+fps*.13)+1)
    words=[(int(x[0]),int(x[-1])+1) for x in beats
           if len(x)>=max(3,math.ceil(fps*.14)) and voice[x].max()>=.28]
    if not words:
        return

    def issue(kind, a, b, text):
        start,end=round((offset+a)/fps,3),round((offset+b)/fps,3)
        return dict(kind=kind,start=start,end=end,detail=f'{start:.2f}–{end:.2f} 秒{text}。')

    def held(a,b):
        span=lips[a:b]
        return bool(len(span)>=3 and np.count_nonzero(span>.19)>=math.ceil(len(span)*.82)
                    and np.count_nonzero(span<.07)==0)

    # Missing a whole voiced phrase is a stronger failure than a small
    # offset. Ignore a few frames at its boundaries to allow natural easing.
    inset=max(1,round(fps*.065))
    for a,b in words:
        area=lips[a+inset:b-inset]
        loud=voice[a+inset:b-inset]>=.20
        if (b-a>=fps*.28 and loud.sum()>=max(3,fps*.11)
                and np.count_nonzero(area[loud]<.07)>=math.ceil(loud.sum()*.9)
                and np.count_nonzero(area>.14)==0):
            return issue('silent',a,b,'有清晰人声，嘴部持续闭合')

    rest=max(5,math.ceil(fps*.40))
    end=words[-1][1]
    if (end+rest<=len(lips) and np.max(voice[end:end+rest])<.08
            and held(end,end+rest) and held(end-max(3,inset),end)):
        return issue('tail',end,end+rest,'尾音结束后仍持续张口')
    for (_,end),(start,_) in zip(words,words[1:]):
        if (start-end>=fps*.24 and np.max(voice[end:start])<.08
                and held(end+inset,start-inset)):
            return issue('pause',end,start,'两次发声之间没有收口')
    start=words[0][0]
    if (start>=rest and np.max(voice[start-rest:start])<.08
            and held(start-rest,start) and held(start,start+max(3,inset))):
        return issue('early',start-rest,start,'配音开始前已持续张口')


def analyze(video, info, ranges, voice, problems=None):
    width,height,count,rate=info
    fps=float(rate)
    factor=min(1.,800/max(width,height))
    size=round(width*factor),round(height*factor)
    model=MODELS/'face_detection_yunet_2023mar.onnx'
    detector=cv2.FaceDetectorYN.create(str(model),'',size,.78) if model.is_file() else None
    limits=[]
    for r in ranges:
        lo=max(0,math.ceil(r['start']*fps-1e-5))
        hi=min(count,math.ceil(r['end']*fps-1e-5))
        anchors={round((a['time']*fps)):a for a in r.get('anchors',[])}
        limits.append((lo,hi,r,anchors))
    positions=[None]*count
    data=np.full(count,np.nan)
    regions=[None]*count
    previous=prev=None
    for j,frame in enumerate(frames(video)):
        if frame.time is not None and abs(frame.time-j/fps)>max(.05,1.4/fps):
            raise JobError('镜头帧率变化较大，已保留原画。')
        current=next((k for k,(lo,hi,_,_) in enumerate(limits) if lo<=j<hi),None)
        if current is None:
            previous=None
            continue
        lo,hi,r,anchors=limits[current]
        full=frame.to_ndarray(format='bgr24')
        image=cv2.resize(full,size,interpolation=cv2.INTER_AREA)
        g=cv2.cvtColor(image,cv2.COLOR_BGR2GRAY)
        cartoon=r.get('stylized',False)
        if j==lo:
            previous=None
        hint=anchors.get(j) or (r.get('mouth') if j==lo else None)
        if hint:
            previous=(hint['x']*size[0], hint['y']*size[1], hint['width']*size[0])
        elif previous is not None:
            previous=flow(prev,g,previous)
        prev=g
        if not cartoon and not anchors and not r.get('mouth'):
            previous=locate(detector,image,previous)
        elif anchors and not r.get('mouth') and min(abs(t-j) for t in anchors)>fps*.32:
            previous=None
        if previous is None:
            continue
        seed=tuple(v/factor for v in previous)
        result=opening(full,seed,cartoon)
        if result is not None:
            positions[j]=seed
            data[j],regions[j]=result
    edits={}
    tests=[]
    for lo,hi,r,_ in limits:
        if hi<=lo:
            continue
        lips=data[lo:hi]
        if problems is not None:
            error=speech_error(lips,voice[lo:hi],fps,lo)
            if error:
                problems.append(error)
        evidence=alignment(lips,voice[lo:hi],fps)
        if evidence is None:
            continue
        cartoon=r.get('stylized',False)
        delayed=abs(evidence['lagMs'])>=max(48,1200/fps) and evidence['best']>=.51 and evidence['best']-evidence['score']>=.16
        rests=lips[voice[lo:hi]<.06]
        stuck=np.isfinite(rests).sum()>=max(4,fps*.13) and np.nanmedian(rests)>.4
        mismatch=cartoon and (evidence['score']<.39 or stuck or held_after_voice(lips,voice[lo:hi],fps))
        tests.append((lo,hi,evidence,cartoon))
        if not (delayed or mismatch):
            continue
        typical=np.nanpercentile(lips,93)
        if typical<.065:
            continue
        # Limit frame-to-frame chatter without shifting the vocal onset or
        # smearing an adjacent actor's words into this turn.
        contour=cv2.GaussianBlur(voice[lo:hi,None],(1,5),max(0.45,fps*.018),
                                 borderType=cv2.BORDER_REPLICATE).ravel()
        for j in range(lo,hi):
            if regions[j] is None or data[j]<.026:
                continue
            other=j+evidence['shift']
            if delayed and lo<=other<hi and np.isfinite(data[other]):
                goal=data[other]
            elif cartoon and mismatch:
                goal=typical*(.06+contour[j-lo]*.94)
            else:
                continue
            ratio=np.clip(goal/data[j],.14 if cartoon else .67,1.42 if cartoon else 1.27)
            if abs(ratio-1)>.045:
                edits[j]=(regions[j],ratio,cartoon)
    return positions,tests,edits


def check(video,audio,output,ranges):
    info=measure(video)
    width,height,count,rate=info
    fps=float(rate)
    samples=read_voice(audio,count/rate)
    voice=rms_track(samples,count,fps)
    if not np.any(voice):
        return dict(state='uncertain',detail='人声不足或近乎静音。')
    problems=[]
    positions,tests,edits=analyze(video,info,ranges,voice,problems)
    summary=[dict(start=round(a/fps,3),end=round(b/fps,3),before=m) for a,b,m,_ in tests]
    if problems:
        # A missing or prolonged performance beat needs a different take,
        # not a large local warp. Keep the original file unmodified.
        return dict(state='rejected',segments=summary,mismatch=problems[0],
                    detail=problems[0]['detail']+'保留原画，建议按对白时码返工。')
    if not tests:
        return dict(state='uncertain',detail='可见嘴部、连续动作或语音证据不足，保留原画。')
    if not edits:
        ok=len(tests)==len(ranges) and all(m['score']>=.4 and abs(m['lagMs'])<=max(48,1100/fps) for _,_,m,_ in tests)
        return dict(state='aligned' if ok else 'uncertain',segments=summary,
                    detail='开合节奏与人声接近。' if ok else '未找到可安全校准的稳定偏差，保留原画。')
    # Keep the voice and picture on a single playback clock in the preview.
    # The project still mixes its original isolated WAV when exporting.
    def edit(j, image):
        if j not in edits:
            return None
        adjust(image, *edits[j])
        return image

    encode(video, output, info, samples, edit, [j in edits for j in range(count)])
    with open_video(output) as verify:
        audio_track = verify.streams.audio[0]
        if abs((audio_track.start_time or 0) * audio_track.time_base) > .002 or abs(
            audio_track.duration * audio_track.time_base - count / rate
        ) > .01:
            raise JobError('复测发现预览音轨时码不符。')
    decoded=measure(output)
    if decoded[:3]!=info[:3] or abs(count/decoded[3]-count/rate)>.0011:
        raise JobError('复核时长、尺寸或帧率不符。')
    after=np.full(count,np.nan)
    for j,frame in enumerate(frames(output)):
        if positions[j] is None:
            continue
        style=next((style for a,b,_,style in tests if a<=j<b),False)
        result=opening(frame.to_ndarray(format='bgr24'),positions[j],style)
        if result:
            after[j]=result[0]
    improved=False
    for row,(a,b,old,cartoon) in zip(summary,tests):
        if not any(i in edits for i in range(a,b)):
            continue
        new=alignment(after[a:b],voice[a:b],fps)
        if new:
            row['after']=new
        if (not new or speech_error(after[a:b],voice[a:b],fps,a)
                or (cartoon and held_after_voice(after[a:b],voice[a:b],fps)) or new['frames']<old['frames']*.9 or new['score']<max(.35,old['score']+.075)
                or abs(new['lagMs'])>max(50,1250/fps) and new['best']>new['score']+.075):
            return dict(state='rejected',segments=summary,detail='候选片复测未稳定改善，保留原画。')
        improved=True
    return dict(state='corrected' if improved else 'rejected',segments=summary,embeddedSpeech=improved,
                detail='按人声节奏微调嘴部，复测通过。' if improved else '未获得改善，保留原画。')


def main():
    if sys.argv[1]=='status':
        print(json.dumps(dict(ready=True)))
        return
    blob=sys.stdin.buffer.read(65537)
    if len(blob)>65536:
        raise JobError('口型检查参数过长。')
    req=json.loads(blob)
    video,audio,output,_=job_paths(blob)
    result=check(video,audio,output,req['ranges'])
    print(json.dumps(dict(ok=True,timing=result),ensure_ascii=False))


if __name__=='__main__':
    try:
        main()
    except Exception as exc:
        print(json.dumps(dict(ok=False,detail=str(exc) if isinstance(exc,JobError) else '口型分析失败，请检查本机组件和素材。'),ensure_ascii=False))
        sys.exit(1)
