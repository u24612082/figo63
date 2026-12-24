"""Download the engine recordings into audio-src/ (gitignored), resuming if interrupted."""
import http.client
import os
import urllib.request
from concurrent.futures import ThreadPoolExecutor

BASE = "https://ftpmirror.your.org/pub/misc/"
C63 = "Mercedes%20AMG%20C63%202009/"
SRT8 = "Dodge%20Challenger%20Shaker%20SRT-8%202015/"
FILES = {
    "t3_ext.wav": ("sonniss2020/individual/Pole%20Position%20-%20" + C63 + "Mercedes_C63_t3_Ext_Start_Fast_Away_Up_Reverse_Stop_Away_By_Up_Stop_Off_Wide_AB_MKH8060.wav", 74811178),
    "t1_onboard.wav": ("sonniss2020/individual/Pole%20Position%20-%20" + C63 + "Mercedes_C63_t1_Onbrd_Start_Slow_Drive_Stop_Reverse_Stop_Drive_Stop_Off_Engine_B.wav", 79345966),
    # Version 2 only: rasp and exhaust pops.
    "srt8_exhaust.wav": ("sonniss2020/individual/Pole%20Position%20-%20" + SRT8 + "Dodge_Challenger_Shaker_SRT8_t5_Onbrd_Drive_Ramps_Stop_Off_Exhaust_Left_DPA4062.wav", 153246336),
    # Huracan and 488 packs.
    "huracan/t10_ext_bys.wav": ("sonniss2019/individual/Pole%20Position%20-%20Lamborghini%20Huracan%202014/lamborghini_huracan_t10_ext_bys_gearshifts_left_turn_point_XY_MKH8040.wav", 98578690),
    "huracan/t12_start_idle_blips.wav": ("sonniss2019/individual/Pole%20Position%20-%20Lamborghini%20Huracan%202014/lamborghini_huracan_t12_ext_start_idle_blips_off_XY_RSM191.wav", 33962954),
    "ferrari/t9_exhaust_steady.wav": ("sonniss2020/individual/Pole%20Position%20-%20Ferrari%20488%202016/ferrari_488_t9_onbrd_drive_steady_RPMs_exhaust_left_RE50.wav", 41057126),
    "ferrari/t5_ext.wav": ("sonniss2020/individual/Pole%20Position%20-%20Ferrari%20488%202016/ferrari_488_t5_ext_fast_up_reverse_away_twice_by_twice_CSS5.wav", 105578708),
}
DEST = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "audio-src")


CHUNK = 2 << 20
WORKERS = 12


def get_chunk(job):
    """Fetch one byte range, retrying because the mirror stalls now and then."""
    name, remote, start, end = job
    for attempt in range(8):
        try:
            req = urllib.request.Request(BASE + remote, headers={
                "User-Agent": "curl/8", "Range": f"bytes={start}-{end}"})
            with urllib.request.urlopen(req, timeout=20) as r:
                if r.status != 206:
                    raise OSError(f"no range support ({r.status})")
                data = r.read()
            if len(data) == end - start + 1:
                with open(os.path.join(DEST, f"{name}.{start}.chunk"), "wb") as f:
                    f.write(data)
                return
        except (OSError, http.client.HTTPException) as e:
            print(f"retry {name}@{start}: {e}", flush=True)
    raise SystemExit(f"gave up on {name}@{start}")


def main():
    """Resume from any .part prefix, fetch the rest in ranges, then join."""
    os.makedirs(DEST, exist_ok=True)
    jobs, todo = [], []
    for name, (remote, size) in FILES.items():
        path = os.path.join(DEST, name)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        if os.path.exists(path) and os.path.getsize(path) == size:
            print("have", name)
            continue
        part = path + ".part"
        have = os.path.getsize(part) if os.path.exists(part) else 0
        starts = list(range(have, size, CHUNK))
        todo.append((path, part, size, starts))
        for s in starts:
            if not os.path.exists(f"{path}.{s}.chunk"):
                jobs.append((name, remote, s, min(s + CHUNK, size) - 1))
    with ThreadPoolExecutor(WORKERS) as pool:
        list(pool.map(get_chunk, jobs))
    for path, part, size, starts in todo:
        with open(part, "ab") as out:
            for s in starts:
                with open(f"{path}.{s}.chunk", "rb") as f:
                    out.write(f.read())
        if os.path.getsize(part) != size:
            raise SystemExit(f"{path}: size mismatch after joining")
        os.replace(part, path)
        for s in starts:
            os.remove(f"{path}.{s}.chunk")
        print("got", path)


if __name__ == "__main__":
    main()
