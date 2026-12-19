"""After practice-voices.cjs publish, compute real RMS waveforms from public
audio packs for the lesson player. Offline. Requires PyAV and numpy."""
from pathlib import Path
import base64
import hashlib
import io
import json

import av
import numpy as np

folder = Path(__file__).resolve().parents[2] / 'public' / 'practice'
manifest = folder / 'clips.json'


def waveform(chunk):
    with av.open(io.BytesIO(chunk), format='mp3') as source:
        frames = [frame.to_ndarray().flatten().astype(float) for frame in source.decode(audio=0)]
        data = np.concatenate(frames)
    rms = np.array([np.sqrt(np.mean(a*a)) for a in np.array_split(data, 48)])
    peak = max(rms)
    assert peak > 0
    return base64.b64encode(np.rint(255*np.sqrt(rms/peak)).astype('uint8').tobytes()).decode('ascii')


def main():
    data = json.loads(manifest.read_text(encoding='utf-8'))
    waves = {}
    for pack in data['packs'].values():
        blob = (folder / 'packs' / (pack['sha256']+'.bin')).read_bytes()
        assert hashlib.sha256(blob).hexdigest() == pack['sha256']
        for ref, pair in pack['entries'].items():
            start, count = pair[:2]
            clip = blob[start:start+count]
            key = hashlib.sha256(clip).hexdigest()
            assert data['clips'][ref] == key
            if key not in waves:
                waves[key] = waveform(clip)
            pair[2:] = [waves[key]]
    manifest.write_text(json.dumps(data, separators=(',', ':'))+'\n', encoding='utf-8', newline='\n')
    print(len(waves), 'distinct waveforms')


if __name__ == '__main__':
    main()
