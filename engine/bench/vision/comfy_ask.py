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
car, mug = (Image.open(HERE / "v" / n).convert("RGB") for n in ("car5_grey_30b.jpg", "mug2_grey_0.jpg"))
began = time.time()
try:
    said = ask([(car, understand.BOXES.format(part="wheel", name="toy car")), (mug, understand.BOXES.format(part="handle", name="mug")), (mug, "What is this? One word.")])
    print("RESULT", [len(understand.read_boxes(x)) for x in said], said, round(time.time() - began), "s", flush=True)
finally:
    print(comfy.tail(2500))
    comfy.stop()
