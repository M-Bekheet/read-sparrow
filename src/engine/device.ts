/** WebGPU capability detection shared by the engine and the worker's model-status probe. */

interface GpuNavigator {
  gpu?: { requestAdapter: () => Promise<unknown | null> };
}

/** True when a WebGPU adapter can be created in this context (worker or window). */
export async function isWebGpuAvailable(): Promise<boolean> {
  try {
    const gpu = typeof navigator === 'undefined' ? undefined : (navigator as GpuNavigator).gpu;
    if (gpu === undefined || typeof gpu.requestAdapter !== 'function') return false;
    const adapter = await gpu.requestAdapter();
    return adapter !== null && adapter !== undefined;
  } catch {
    return false;
  }
}
