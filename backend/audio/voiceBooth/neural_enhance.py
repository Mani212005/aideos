# File Description: Run a local Resemble Enhance checkpoint in an isolated inference process.
# Inputs and outputs: Mono WAV and output path -> enhanced float WAV and selected device.
# Used by: neuralEnhance.ts.
import importlib.abc
import importlib.util
import sys
from pathlib import Path


# Expose just the training imports that Resemble references during inference.
class TrainingImports(importlib.abc.MetaPathFinder, importlib.abc.Loader):
    names = {
        "deepspeed",
        "deepspeed.accelerator",
        "deepspeed.runtime",
        "deepspeed.runtime.engine",
        "deepspeed.runtime.utils",
    }

    # Leave unrelated imports to Python.
    def find_spec(self, fullname, path=None, target=None):
        if fullname in self.names:
            return importlib.util.spec_from_loader(fullname, self, is_package=True)
        return None

    # Use standard module creation.
    def create_module(self, spec):
        return None

    # No distributed training is initialized by the inference entry point.
    def exec_module(self, module):
        module.DeepSpeedConfig = object
        module.DeepSpeedEngine = object
        module.get_accelerator = lambda: None
        module.clip_grad_norm_ = None


# Keep legacy compatibility changes private to this worker.
def compatibility(torch):
    import scipy.optimize

    if not hasattr(torch.jit, "script"):
        torch.jit.script = lambda fn, *a, **kw: fn
    if importlib.util.find_spec("deepspeed") is None:
        sys.meta_path.insert(0, TrainingImports())
    solve = scipy.optimize.fsolve

    # NumPy 2 no longer converts a one-element array to a scalar implicitly.
    def scalar_solution(*args, **kwargs):
        result = solve(*args, **kwargs)
        return float(result[0]) if getattr(result, "size", 0) == 1 else result

    scipy.optimize.fsolve = scalar_solution


# Share of the removed sound (room, air) that stays in, so the voice never sits in dead silence: 0.28 is 11 dB down.
# The owner chose this level by ear on 2026-12-25.
AMBIENCE = 0.28
# Pieces stay short enough for a shared 16 GB machine.
MAX_PIECE_SEC = 8.0
MIN_PIECE_SEC = 3.0
CONTEXT_SEC = 0.3
FADE_SEC = 0.02


# Cut the take at its quietest moments, so no seam between restored pieces ever falls inside a word.
def split_points(samples, rate):
    import numpy

    size = rate // 50
    count = len(samples) // size
    level = (samples[: count * size].reshape(count, size) ** 2).mean(axis=1)
    level = numpy.convolve(level, numpy.ones(5) / 5, mode="same")
    points = [0]
    while len(samples) - points[-1] > MAX_PIECE_SEC * rate:
        first = int((points[-1] + MIN_PIECE_SEC * rate) // size)
        last = min(count - 1, int((points[-1] + MAX_PIECE_SEC * rate) // size))
        points.append((first + int(level[first:last].argmin())) * size)
    return points + [len(samples)]


# Resolve weights explicitly so the package never invokes its download helper.
def main():
    package = importlib.util.find_spec("resemble_enhance")
    if not package or not package.origin:
        return 3
    # The permanent install keeps its weights beside the environment; older installs keep them inside the package.
    run_dir = Path(sys.prefix) / "weights" / "enhancer_stage2"
    if not run_dir.is_dir():
        run_dir = Path(package.origin).parent / "model_repo" / "enhancer_stage2"
    if not (run_dir / "ds/G/default/mp_rank_00_model_states.pt").is_file() or not (run_dir / "hparams.yaml").is_file():
        return 3

    try:
        import soundfile
        import torch

        compatibility(torch)
        from resemble_enhance.enhancer import inference as runtime
        from torchaudio.functional import resample
    except ModuleNotFoundError:
        return 3

    audio, sr = soundfile.read(sys.argv[1], dtype="float32")
    wav = torch.from_numpy(audio)

    # Only the denoiser runs. Resynthesizing the voice cleaned pauses a little more, but it changed words ("giant" became
    # "jank") and moved the sound away from the speaker. The denoiser keeps every word and the speaker's own voice.
    def restore(device):
        rate = 44100
        source = resample(wav, sr, rate, lowpass_filter_width=64)
        out = torch.zeros_like(source)
        context, fade = int(CONTEXT_SEC * rate), int(FADE_SEC * rate)
        cuts = split_points(source.numpy(), rate)
        for start, stop in zip(cuts, cuts[1:]):
            # Each phrase is cleaned with a little of its surroundings, then joined inside the pause.
            left, right = max(0, start - context), min(len(source), stop + context)
            piece, _ = runtime.denoise(source[left:right], rate, device, run_dir=run_dir)
            piece = piece.cpu()
            piece = piece + AMBIENCE * (source[left:right] - piece)
            begin, end = max(0, start - fade // 2), min(len(source), stop + fade // 2)
            gain = torch.ones(end - begin)
            if start > 0:
                gain[:fade] = torch.linspace(0, 1, fade)
            if stop < len(source):
                gain[-fade:] = torch.linspace(1, 0, fade)
            out[begin:end] += piece[begin - left : end - left] * gain
            if device == "mps":
                torch.mps.empty_cache()
        return out, rate

    device = "mps" if torch.backends.mps.is_available() else "cpu"
    if device == "mps":
        try:
            torch.mps.set_per_process_memory_fraction(0.5)
            enhanced, rate = restore(device)
        except (RuntimeError, NotImplementedError):
            device = "cpu"
            runtime.load_enhancer.cache_clear()
            torch.mps.empty_cache()
    if device == "cpu":
        # Avoid oneDNN ARM code generation failures on grouped anti-aliasing convolutions.
        torch.backends.mkldnn.enabled = False
        enhanced, rate = restore(device)
    if not enhanced.numel() or not torch.isfinite(enhanced).all():
        raise ValueError("Enhancement produced invalid samples")
    soundfile.write(sys.argv[2], enhanced.cpu().numpy(), rate, subtype="FLOAT")
    print(device, len(audio))
    return 0


if __name__ == "__main__":
    sys.exit(main())
