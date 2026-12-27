"""What a run costs: Modal's list prices per second (modal.com/pricing, read 27 Dec 2026). An estimate; Modal's bill decides."""
GPU = {"L4": 0.000206, "A10": 0.000275, "A10G": 0.000275, "L40S": 0.000553, "A100-80GB": 0.000747}
CPU_CORE = 0.0000131
MEMORY_GIB = 0.00000222


def per_second(gpu, cores=4.0, memory_gib=32.0):
    if gpu not in GPU:
        raise ValueError(f"No price is known for the GPU {gpu}. Choose from {', '.join(GPU)}.")
    return GPU[gpu] + cores * CPU_CORE + memory_gib * MEMORY_GIB


def usd(seconds, gpu, cores=4.0, memory_gib=32.0):
    return round(max(0.0, seconds) * per_second(gpu, cores, memory_gib), 5)
