# Benchmark

What the same job costs your computer when you run it there and when Imperius sends it to the cloud.

- **Job:** [`workload.sh`](workload.sh) downloads Vue 3.5.13, installs its dependencies, checks its types, builds every package and runs its unit tests.
- **Measure:** [`measure.ps1`](measure.ps1) puts the command in a Windows job object, which counts the CPU time and the peak memory of every process it starts. Nothing is sampled or estimated.
- **Data:** [`results.json`](results.json) has every run. The README shows the medians, and a test fails if they do not match.

The time with Imperius includes everything: sending the code, the cloud session and bringing the result back. It does not include creating the session, which happens once. The CPU and memory of the cloud machine are not counted, since they are not yours.

Every run starts from a clean folder, with the packages already in the download cache on both sides. The first run on a machine also downloads them, so it is not counted.

## Repeat it

On Windows, in your own private clone of this repository:

```powershell
powershell -ExecutionPolicy Bypass -File bench/measure.ps1 -Command "bash bench/workload.sh"
powershell -ExecutionPolicy Bypass -File bench/measure.ps1 -Command "node bin/imperius.mjs bench"
```

Your figures will change with your computer, your connection and the load of the cloud.
