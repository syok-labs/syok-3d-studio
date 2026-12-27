"""The Modal side, without a Modal account: it loads, its limits hold and wrong settings stop before anything is built."""
import os
import re
import subprocess
import sys
from pathlib import Path

import pytest

pytest.importorskip("modal")
ENGINE = Path(__file__).resolve().parents[1]
SOURCE = (ENGINE / "app.py").read_text()


def load(**env):
    code = ("import app, json; print(json.dumps([app.GPU, app.MAX_SECONDS, app.MACHINES, app.IDLE, app.usd(600), app.most()]))")
    return subprocess.run([sys.executable, "-c", code], cwd=ENGINE, env={**os.environ, **env}, capture_output=True, text=True)


def test_defaults_and_the_dearest_run():
    import json
    gpu, seconds, machines, idle, run, most = json.loads(load().stdout)
    assert (gpu, seconds, machines, idle) == ("L40S", 600, 1, 60)
    assert run == pytest.approx(0.40586, abs=1e-5) and most == pytest.approx((180 + 720) * (0.000553 + 4 * 0.0000131 + 80 * 0.00000222), abs=1e-5)


@pytest.mark.parametrize("env", [{"SYOK_3D_GPU": "H9000"}, {"SYOK_3D_MAX_SECONDS": "99999"}, {"SYOK_3D_MAX_MACHINES": "50"}, {"SYOK_3D_IDLE_SECONDS": "3600"}])
def test_wrong_settings_stop_at_once(env):
    assert load(**env).returncode != 0


def test_the_paid_step_is_bounded_and_the_web_address_is_locked():
    paid = SOURCE[SOURCE.index("gpu=GPU"):SOURCE.index("def gpu_run")]
    for part in ("timeout=MAX_SECONDS + GRACE", "max_containers=MACHINES", "scaledown_window=IDLE", "retries=0"):
        assert part in paid
    assert SOURCE.count("gpu=GPU") == 1 and "requires_proxy_auth=True" in SOURCE
    assert all(len(x) == 40 for x in re.findall(r'\.git", "([0-9a-f]+)"', SOURCE)) and SOURCE.count('.git", "') == 2


def test_the_build_ends_with_the_checks():
    assert SOURCE.index("--quick-test-for-ci") < SOURCE.index("IMPORT FAILED") < SOURCE.index("syok3d.guard --site")


def test_the_deploy_workflow_only_starts_by_hand():
    y = (ENGINE.parent / ".github" / "workflows" / "deploy-engine.yml").read_text()
    on = y[y.index("\non:"):y.index("\npermissions:")]
    assert "workflow_dispatch" in on and not re.search(r"\b(push|pull_request|schedule)\b", on)
