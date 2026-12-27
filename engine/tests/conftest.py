import sys
from pathlib import Path

import torch

# One thread: these are many small steps, and on a shared or small machine more threads made them three times slower.
torch.set_num_threads(1)
ENGINE = Path(__file__).resolve().parents[1]
for p in (ENGINE, ENGINE / "tests"):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))
