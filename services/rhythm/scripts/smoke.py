"""Run the in-container smoke test and fail loudly on a bad stack."""

import modal

if __name__ == "__main__":
    smoke = modal.Function.from_name("mixzen-rhythm", "smoke")
    result = smoke.remote()
    print(result)
    assert result["downbeatsSubsetOfBeats"], "downbeats are not a subset of beats"
    assert result["beats"] > 40, f"expected ~60 beats in 30s at 120bpm, got {result['beats']}"
    print("OK")
