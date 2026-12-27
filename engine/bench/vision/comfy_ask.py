"""The engine's ask_graph with the REAL vision model file in the real ComfyUI (CPU, slow): does it load, does it see the picture?"""
import sys
import tempfile
import time
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1]))
from syok3d import runner, understand  # noqa: E402

comfy = runner.Comfy(sys.argv[1], sys.argv[2], tempfile.mkdtemp(), extra=["--cpu"])
comfy.start()
work = runner.Run(comfy, lambda: None, lambda: 9999, Path(tempfile.mkdtemp()), comfy.input / "job", comfy.output / "job")
work.src.mkdir(parents=True)
ask = understand.Gatekeeper().asker(work)
mug = Image.open(HERE / "v" / "mug2_grey_0.jpg").convert("RGB").resize((256, 256))
last = [time.time()]


def alive():
    if time.time() - last[0] > 120:
        last[0] = time.time()
        print("...", " ".join(comfy.tail(300).split())[-250:], flush=True)


work.check = alive
try:
    for length, text in ((4, "What is this? One word."), (60, understand.BOXES.format(part="handle", name="mug"))):
        began = time.time()
        said = ask([(mug, text)], length)
        print("RESULT", len(understand.read_boxes(said[0])), said, round(time.time() - began), "s", flush=True)
finally:
    print(comfy.tail(2500))
    comfy.stop()
