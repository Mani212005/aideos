# File Description: Run a local Resemble Enhance checkpoint in an isolated inference process.
# Inputs and outputs: Mono WAV and output path -> enhanced float WAV and selected device.
# Used by: neuralEnhance.ts.
import importlib.abc
import importlib.util
import sys
from functools import partial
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


# Resolve weights explicitly so the package never invokes its download helper.
def main():
    package = importlib.util.find_spec("resemble_enhance")
    if not package or not package.origin:
        return 3
    run_dir = Path(package.origin).parent / "model_repo" / "enhancer_stage2"
    if not (run_dir / "ds/G/default/mp_rank_00_model_states.pt").is_file() or not (run_dir / "hparams.yaml").is_file():
        return 3

    try:
        import soundfile
        import torch

        compatibility(torch)
        from resemble_enhance.enhancer import inference as runtime
    except ModuleNotFoundError:
        return 3

    # Bound working memory while retaining the library's overlap alignment and crossfades.
    runtime.inference = partial(runtime.inference, chunk_seconds=8.0)
    audio, sr = soundfile.read(sys.argv[1], dtype="float32")
    wav = torch.from_numpy(audio)

    # Use the same solver and denoising settings on both accelerators.
    def restore(device):
        return runtime.enhance(wav, sr, device, nfe=32, solver="midpoint", lambd=0.9, tau=0.5, run_dir=run_dir)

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
