#!/usr/bin/env python3
"""Render recorded three-browser games at original speed with a timing strip.

    /usr/bin/python3 render.py bench/runs/ocean

The driver's WAVs, event timestamps and video are read-only inputs. The strip
uses scripted speaker names and original dialogue, not transcription results.
Set PRESENT_BENCH_WORKSPACE to a checkout containing public/fonts if needed.
"""
import argparse
import array
import hashlib
import html
import json
import math
import os
import subprocess
import tempfile
import wave
from functools import lru_cache
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

BASE = Path(__file__).resolve().parent
FONTS = Path(os.getenv('PRESENT_BENCH_WORKSPACE', BASE.parent.parent)) / 'public/fonts'
if not FONTS.is_dir():
    FONTS = next((p / 'public/fonts' for p in BASE.parents if (p / 'public/fonts').is_dir()), FONTS)
WIDTH, HEIGHT, BAND, FPS, RATE = 1440, 960, 120, 15, 24000
TITLES = {'ocean': 'Ocean rescue', 'trucks': 'Food truck race', 'museum': 'Museum mystery'}
ACCENTS = {'ocean': '#90f1db', 'trucks': '#ffca68', 'museum': '#dbc1fe'}
SURFACES = {'ocean': '#0c363c', 'trucks': '#382421', 'museum': '#2d2540'}


def probe(path):
    return json.loads(subprocess.check_output([
        'ffprobe', '-v', 'error', '-show_entries',
        'format=duration:stream=codec_type,codec_name,width,height,duration,nb_frames',
        '-of', 'json', str(path),
    ]))


def length(path):
    info = probe(path)
    frame = next(e for e in info['streams'] if e['codec_type'] == 'video')
    if (frame['width'], frame['height']) != (WIDTH, HEIGHT):
        raise ValueError('Expected 1440 × 960 viewport')
    duration = info.get('format', {}).get('duration')
    if not duration or duration == 'N/A':
        result = subprocess.check_output([
            'ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries',
            'packet=pts_time,duration_time', '-of', 'csv=p=0', str(path),
        ]).decode().strip().splitlines()[-1].split(',')
        duration = float(result[0]) + (float(result[1]) if len(result) > 1 and result[1] != 'N/A' else .04)
    return float(duration)


@lru_cache(maxsize=32)
def font(weight, size):
    pattern = {'book': 'jizBR*.ttf', 'bold': '*RZthTg.ttf', 'medium': '*kJxhTg.ttf'}[weight]
    return ImageFont.truetype(str(next(FONTS.glob(pattern))), size)


def fitted(text, width, size, weight='medium'):
    size = min(size, math.floor(size * width / max(1, font(weight, size).getlength(text))))
    return font(weight, max(10, size))


def clock(seconds):
    ms = max(0, round(seconds * 1000))
    return '%02d:%02d:%02d.%03d' % (ms // 3600000, ms // 60000 % 60, ms // 1000 % 60, ms % 1000)


def sound_edge(samples):
    # Same RMS and per-sample gate as the 48 kHz, 128-sample browser probe.
    for offset in range(0, len(samples), 64):
        group = samples[offset:offset + 64]
        if sum(x*x for x in group) > 32.768**2 * len(group):
            return offset + next(i for i, v in enumerate(group) if abs(v) > 32)
    raise ValueError('The voice clip is silent')


def caption_pages(text):
    """Wrap balanced captions at punctuation, max two lines per page."""
    f = font('medium', 24)
    words = text.split()
    lines = []
    while words:
        end = 1
        while end < len(words) and f.getlength(' '.join(words[:end+1])) <= 853:
            end += 1
        if end < len(words):
            nearby = [i for i in range(1, end+1) if words[i-1][-1] in '.!?,;:—'
                      and f.getlength(' '.join(words[:i])) > 505]
            if nearby:
                end = nearby[-1]
        lines.append(' '.join(words[:end]))
        words = words[end:]
    pages = ['\n'.join(lines[i:i+2]) for i in range(0, len(lines), 2)]
    if len(pages) > 1 and len(pages[-1]) < 22 and '\n' in pages[-2]:
        before, last = pages[-2].split('\n')
        pages[-2:] = [before, last + '\n' + pages[-1]]
    return pages or ['']


def audio(run, ref, duration, target):
    mix = array.array('i', [0]) * math.ceil(duration * RATE)
    starts, cues, hashes = [], [], []
    for step in run['steps']:
        file = Path(step['file'])
        clip = Path(os.environ['PRESENT_BENCH_AUDIO']) / file.name if 'PRESENT_BENCH_AUDIO' in os.environ else BASE / 'bench' / file
        # Clip-level hashes bind a winning or losing branch to its exact recorded input.
        if not clip.exists() and not file.is_absolute():
            clip = BASE / file
        digest = hashlib.sha256(clip.read_bytes()).hexdigest()
        if step.get('sha256') and digest != step['sha256']:
            raise ValueError(f'Audio changed after recording: {file.name}')
        hashes.append(digest)
        with wave.open(str(clip), 'rb') as f:
            if (f.getframerate(), f.getnchannels(), f.getsampwidth()) != (RATE, 1, 2):
                raise ValueError('Expected mono 24 kHz PCM16')
            pcm = array.array('h', f.readframes(clip.stat().st_size // 2))
        first = (step['firstAudible'] - ref) / 1000
        last = (step['lastAudible'] - ref) / 1000
        if first < -.1 or last > duration + .1 or last <= first:
            raise ValueError('Speech outside the recording. Check the clock.')
        edge = sound_edge(pcm)
        start = first - edge / RATE
        pos = round(start * RATE)
        for i in range(max(0, -pos), min(len(pcm), len(mix) - pos)):
            mix[pos+i] += pcm[i]
        starts.append([step['n'], round(start, 3), round(first, 3), round(last, 3)])
        # Subtitles identify the scripted speaker, not inferred speaker identity.
        caption = step.get('recordedText') or step['text']
        pages = caption_pages(caption)
        chars = sum(len(p) for p in pages)
        cursor = first
        for i, page in enumerate(pages):
            end = last if i == len(pages)-1 else cursor + (last-first) * len(page)/chars
            cues.append((cursor, end, step['speaker'], page, step['n']))
            cursor = end
    peak = max(max(mix), -min(mix))
    gain = min(1.12, 29300 / max(1, peak))
    with wave.open(str(target / 'sound.wav'), 'wb') as f:
        f.setparams((1, 2, RATE, 0, 'NONE', 'not compressed'))
        for k in range(0, len(mix), RATE):
            f.writeframesraw(array.array('h', (round(x*gain) for x in mix[k:k+RATE])).tobytes())
    captions = ['WEBVTT', '']
    for a, b, speaker, text, _ in sorted(cues):
        captions.extend([f'{clock(a)} --> {clock(min(duration,b))}', html.escape(speaker+' · '+text, quote=False), ''])
    (target / 'voices.vtt').write_text('\n'.join(captions)+'\n')
    return dict(micTimes=starts, inputHashes=hashes, peak=peak, gain=gain), cues


@lru_cache(maxsize=3)
def symbol(mode):
    # Original spot illustration for each game, drawn only in the timing strip.
    hi = Image.new('RGBA', (256, 256))
    d = ImageDraw.Draw(hi)
    ink, accent = SURFACES[mode], ACCENTS[mode]
    d.ellipse((8, 8, 248, 248), fill=accent)
    if mode == 'ocean':
        d.ellipse((98,53,155,110), fill=ink)
        for offset in (143,181):
            path = [(x, round(offset + 11 * math.sin((x-18)/13))) for x in range(46, 210)]
            d.line(path, fill=ink, width=12)
    elif mode == 'trucks':
        d.rounded_rectangle((45,64,153,161), radius=11, fill=ink)
        d.polygon([(163,91),(185,91),(214,123),(214,161),(163,161)],fill=ink)
        d.polygon([(170,104),(180,104),(194,121),(170,121)],fill=accent)
        for x in [81,180]:
            d.ellipse((x-22,145,x+22,189), fill=ink,outline=accent,width=6)
        d.rectangle((61,83,138,121),fill=accent)
        for x in [60,79,98,117,136]:
            d.ellipse((x-6,78,x+6,95),fill=ink)
    else:
        d.polygon([(38,95),(128,48),(218,95)], fill=ink)
        d.ellipse((118,69,138,89),fill=accent)
        for x in [71,109,147,185]:
            d.rectangle((x-10,106,x+10,174),fill=ink)
        d.line((48,185,208,185), fill=ink,width=13)
        d.line((37,204,219,204), fill=ink,width=8)
    return hi.resize((64,64), Image.Resampling.LANCZOS)


def draw(mode, n, total, heading, lines, pair, missed):
    bg, paper = SURFACES[mode], '#faf8ef'
    accent, muted = ACCENTS[mode], '#bdccc7'
    band = Image.new('RGB', (WIDTH, BAND), bg)
    d = ImageDraw.Draw(band)
    for i in range(total):
        start, stop = round(WIDTH * i / total), round(WIDTH * (i+1) / total) - 3
        d.rectangle((start,0,stop,4),fill='#ff9876' if i+1 in missed else accent if i<n else '#445958')
    mark = symbol(mode)
    band.paste(mark, (20,30), mark)
    d.text((100,40), 'PRESENT', fill=muted, font=font('bold',15), anchor='lm')
    d.text((99,75), TITLES[mode], fill=paper, font=fitted(TITLES[mode],146,33,'book'), anchor='lm')
    for x in (263, 1170):
        d.line((x,23,x,101), fill='#425451')
    d.text((290,28), heading, fill=accent, font=fitted(heading,850,16,'bold'), anchor='lm')
    for i, line in enumerate(lines[:2]):
        d.text((289, 61+30*i if len(lines)>1 else 74), line, fill=paper, font=fitted(line,855,24), anchor='lm')
    for j, (label, text) in enumerate(pair):
        y = 44 + 37*j
        d.text((1196, y), label, font=fitted(label,117,17), fill=muted, anchor='lm')
        color = '#ffb095' if text == 'Miss' else accent if text != '—' else muted
        d.text((1414, y), text, font=fitted(text,97,19,'bold'), fill=color, anchor='rm')
    return band


def latency(ms):
    if ms is None:
        return '—'
    suffix = f'{round(abs(ms))} ms' if abs(ms) < 1000 else f'{abs(ms)/1000:.2f} s'
    return ('−' if ms < 0 else '') + suffix


def sequence(run, ref, duration, cues, target):
    """Cut only the lower strip. Never trim, retime or recompose the screen."""
    turns = run['steps']
    scenes = sorted([s for s in run.get('scenes',[]) if s.get('title') and s.get('at')], key=lambda s:s['at'])
    sec = lambda t: (t-ref)/1000
    cuts = {0.0, duration}
    def cut(t):
        if 0 < t < duration:
            cuts.add(t)
    for a, b, *_ in cues:
        cut(a)
        cut(b)
    for turn in turns:
        for key in ('begin', 'lastAudible', 'end'):
            cut(sec(turn[key]))
        for key in ('lastCaption', 'both'):
            offset = turn['ms'].get(key)
            if offset is not None:
                cut(sec(turn['lastAudible'] + offset))
    for scene in scenes:
        cut(sec(scene['at']))
        cut(sec(scene['at']) + 3.25)
    for key in ('ready','end'):
        if run.get(key):
            cut(sec(run[key]))
    initial = run.get('initials') or [run.get(k) or {} for k in ('initial','peerInitial','thirdInitial')]
    clear = len(initial) == 3 and all(i.get(k) == 0 for i in initial for k in ('shapes','captions','activities','assets'))

    def description(t):
        active = next((cue for cue in cues if cue[0] <= t < cue[1]), None)
        turn = next((s for s in reversed(turns) if sec(s['begin']) <= t), None)
        seen = [s for s in turns if sec(s['end']) <= t]
        misses = tuple(s['n'] for s in seen if not s['passed'])
        n = turn['n'] if turn else 0
        if active:
            n = active[-1]
            turn = next(s for s in turns if s['n'] == n)
        scene = next((s for s in reversed(scenes) if sec(s['at']) <= t < sec(s['at']) + 3.25), None)
        if not turn:
            started = run.get('ready') and sec(run['ready']) <= t
            title = 'EMPTY ROOM' if clear else 'OPENING THE ROOM'
            message = ('No shapes, saved captions or activities at the first check.' if clear else
                       'The browsers are joining the same room.')
            if started:
                title = 'LISTENING'
                message = 'Timing begins at the end of each spoken line.'
            return 0, title, [message], [('Input', 'Voice'), ('Turn', f'0 / {len(turns)}')], misses

        def observed(key):
            ms = turn['ms'].get(key)
            return ms if ms is not None and sec(turn['lastAudible'] + ms) <= t else None

        prefix = f'{n:02d}  /  {len(turns):02d}      '
        measures = [('Caption', latency(observed('lastCaption'))), ('All three', latency(observed('both')))]
        if active:
            speaker, line = active[2:4]
            return n, prefix + speaker.upper(), line.splitlines(), measures, misses
        if scene and scene['at'] >= turn['lastAudible']:
            detail = scene['title']
            return n, prefix + 'ON THE CANVAS', caption_pages(detail)[0].splitlines(), measures, misses
        if observed('both') is None and turn.get('held') and turn.get('passed') and sec(turn['end']) <= t:
            measures[-1] = ('State', 'Held')
        if len(seen) == len(turns) and run.get('end') and sec(run['end']) <= t:
            passed = sum(1 for s in seen if s['passed'])
            return n, 'END OF RUN', ['The progress bar shows the recorded checks for each voice turn.'], [
                ('Passed', f'{passed} / {n}'), ('Missed', str(n-passed))], misses
        if sec(turn['end']) <= t:
            tag = 'PASSED' if turn['passed'] else 'MISS'
        elif sec(turn['lastAudible']) <= t:
            tag = 'CHECKING'
        else:
            return n, prefix + 'LISTENING', ['Waiting for the next speaker.'], measures, misses
        text = caption_pages(turn.get('goal') or 'Check the shared canvas')[0].splitlines()
        return n, prefix + 'TEST GOAL    ·    ' + tag, text, measures, misses

    events = []
    for t in sorted(cuts)[:-1]:
        desc = description(t + .0001)
        if not events or desc != events[-1][1]:
            events.append((t,desc))
    concat = ['ffconcat version 1.0']
    for index, (t, desc) in enumerate(events):
        first = round(25*t)
        end = round(25*events[index+1][0]) if index+1 < len(events) else math.ceil(25*duration) + 6
        if end <= first:
            continue
        image = f'cue{index:04}.png'
        draw(run['edition'], desc[0], len(turns), *desc[1:]).save(target / image, compress_level=1)
        concat.extend(['file '+image, f'duration {(end-first)/25:.3f}'])
    concat.append('file '+image)
    (target / 'strip.ffconcat').write_text('\n'.join(concat)+'\n')


def render(folder, outdir=None):
    folder = folder.resolve()
    run = json.loads((folder/'result.json').read_text())
    src = folder/'raw.webm'
    duration = length(src)
    start = run['videoEnd'] - duration * 1000
    if not 0 < duration < 3600 or abs(start-run['recordTime']) > 4000:
        raise ValueError('Check the browser video clock')
    if run.get('edition') not in TITLES:
        raise ValueError('Unsupported game edition')
    if run.get('status') != 'complete' or not run.get('steps'):
        raise ValueError('Need a completed capture')
    out = Path(outdir).resolve() if outdir else folder
    out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out, prefix='.film-') as tmp:
        temp = Path(tmp)
        metadata, speech = audio(run, start, duration, temp)
        sequence(run, start, duration, speech, temp)
        video = temp / 'run.mp4'
        maxk = max(180, min(2000, int(23_000_000*8/duration/1000)-100))
        title = TITLES[run['edition']]
        subprocess.run([
            'ffmpeg', '-nostdin', '-v', 'error', '-y', '-filter_complex_threads', '1',
            '-threads', '2', '-i', str(src), '-threads', '1', '-f', 'concat', '-safe', '1',
            '-i', str(temp/'strip.ffconcat'), '-i', str(temp/'sound.wav'),
            '-filter_complex', f'[0:v]setpts=PTS-STARTPTS,fps={FPS},setsar=1,format=yuv420p[screen];'
            f'[1:v]fps={FPS},setsar=1,format=yuv420p[band];[screen][band]vstack=inputs=2:shortest=1[out]',
            '-map','[out]','-map','2:a:0','-c:v','libx264','-threads','2','-crf','19','-preset','veryfast',
            '-maxrate',f'{maxk}k','-bufsize',f'{maxk*2}k','-g',str(FPS*3),'-pix_fmt','yuv420p',
            '-c:a','aac','-b:a','96k','-movflags','+faststart','-t',f'{duration:.5f}',
            '-metadata',f'title=PRESENT · {title} · Shared room voice trial',str(video),
        ], check=True)
        info = probe(video)
        if [s['codec_name'] for s in info['streams']] != ['h264','aac']:
            raise ValueError('Unexpected output codecs')
        if any(abs(float(s['duration'])-duration) > .20 for s in info['streams']):
            raise ValueError('Output duration differs from source')
        metadata.update(videoEpoch=start, recordTime=run['recordTime'], sourceDuration=duration,
                        probe=info, bytes=video.stat().st_size, crf=19, fps=FPS)
        (temp / 'video.json').write_text(json.dumps(metadata, indent=2)+'\n')
        for name in ('voices.vtt', 'video.json', 'run.mp4'):
            os.replace(temp / name, out / name)
        print(folder.name, round(duration, 2), 'seconds,', len(run['steps']), 'turns,', metadata['bytes'], 'bytes', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('run', nargs='+', type=Path)
    parser.add_argument('--out', type=Path, help='Override the output folder')
    args = parser.parse_args()
    if args.out and len(args.run) > 1:
        parser.error('--out requires a single capture')
    for capture in args.run:
        render(capture, args.out)
