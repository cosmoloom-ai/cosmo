# Principles for firmware, FPGA and machine learning

Beside `principles.md`; read the section of the project at hand.

## Embedded and IoT

For firmware and devices (the Manifest's Embedded preset turns these on). Sources: NASA/JPL "Power of Ten", MISRA C:2023 / MISRA C++,
SEI CERT C, Barr Group Embedded C Coding Standard, IEC 61508 / ISO 26262 practice, ETSI EN 303 645
and IEC 62443-4-2 for device security.

| id | principle | details |
|---|---|---|
| P-EMB-MEM | **No dynamic memory after start-up**: static or init-time allocation, fixed and checked buffer bounds | `malloc` in the main loop, heap fragmentation, unchecked indexes |
| P-EMB-BOUNDED | **Bounded loops, no recursion**: every loop (also retries, polling) has a provable upper bound | `while (!ready) {}` without timeout, recursive parsers |
| P-EMB-ISR | **Short, safe interrupt handlers**: record and signal only; shared data atomic / volatile or in short critical sections | `printf` or allocation in an ISR, torn multi-byte reads |
| P-EMB-HAL | **Hardware behind a HAL**: registers and peripherals only in the HAL / driver layer; application logic builds and is unit-tested on the host | register writes in business logic, logic only testable on the board |
| P-EMB-SAFE-SUBSET | **Safe language subset** (MISRA C/C++, CERT C): fixed-width types, every return value checked, no implicit narrowing or undefined behaviour | `int` for register widths, ignored return codes, signed overflow |
| P-EMB-WARN | **Zero warnings**: strictest compiler warnings as errors plus a static analyser | `-w`, warnings silenced with casts or pragmas |
| P-EMB-FAILSAFE | **Defined safe state**: watchdog, fault handlers and assertions reach a defined safe state and record the cause | silent reset loops, watchdog kicked from an ISR |
| P-EMB-BUDGET | **Memory and timing budgets**: flash, RAM, stack and timing budgets written down; changes report their effect | no map-file review, stack overflow found in the field |
| P-EMB-UPDATE | **Secure firmware and updates**: signed, verified, rollback-safe updates; no hard-coded secrets; debug ports locked in production | unsigned OTA, shared default passwords, open JTAG/SWD |

These are guidance for agents and review; C/C++ projects enforce them with their own tools
(compiler flags, a MISRA checker, cppcheck, clang-tidy) in CI.

## FPGA, HDL and high-level synthesis

For RTL designs, IP cores and HLS kernels (the Manifest's FPGA preset turns these on). Sources: IEEE 1800 SystemVerilog, IEEE 1076 VHDL,
RTCA DO-254 and IEC 61508 practice, AMD/Xilinx UltraFast Design Methodology (UG949), Intel
recommended HDL coding styles; for HLS AMD Vitis HLS, Intel HLS Compiler / oneAPI FPGA, Siemens
Catapult.

| id | principle | details |
|---|---|---|
| P-FPGA-SYNC | **Synchronous design**: one active clock edge per domain, clock enables instead of gated or derived clocks in fabric | combinational loops, inferred latches from incomplete if/case |
| P-FPGA-CDC | **Safe clock-domain crossings**: 2-FF synchronisers for single bits, handshake or async FIFO with Gray pointers for buses; documented and CDC-checked | a bus sampled directly in another domain |
| P-FPGA-RESET | **Documented reset strategy**: one per domain, asynchronous assert / synchronous de-assert | relying on power-up values the device does not guarantee |
| P-FPGA-TIMING | **Complete timing constraints**: clocks, I/O delays, justified false / multicycle paths; positive slack in all corners | unconstrained paths, blanket false paths |
| P-FPGA-VERIFY | **Self-checking verification**: SVA assertions, functional coverage, UVM or cocotb; regression green before synthesis | "verified" by looking at waveforms |
| P-FPGA-SYNTH | **Synthesisable, portable RTL**: simulation-only constructs only in testbenches; zero critical warnings | `#delays` or `initial` logic in RTL, ignored synthesis warnings |
| P-FPGA-FSM | **Explicit, safe state machines**: enumerated states, default / others to a safe state, recovery from illegal states (SEU-aware where safety matters) | a state register with unreachable codes and no recovery |
| P-FPGA-IP | **Wrapped IP, standard interfaces**: vendor primitives behind wrappers; AXI4 / AXI4-Stream / Avalon / Wishbone with a documented protocol | vendor primitives scattered through the design |
| P-FPGA-BUDGET | **Resource and power budgets**: LUT, FF, BRAM, DSP, I/O and power recorded; changes report utilisation and timing | a full device found at the last build |
| P-FPGA-BITSTREAM | **Protected bitstreams**: encrypted and authenticated, JTAG / readback locked in production, keys never in the repository | plain bitstreams, keys in the project folder |
| P-HLS-CSIM | **C simulation and C/RTL co-simulation** with the same self-checking testbench before export | exporting IP that never ran co-simulation |
| P-HLS-SUBSET | **Synthesisable C/C++ subset**: no dynamic memory, recursion or system calls; static loop bounds, fixed-size arrays; ap_int / ap_fixed or ac_int / ac_fixed | `malloc`, `std::vector` growth, unbounded `while` in a kernel |
| P-HLS-PRAGMA | **Deliberate directives**: pipeline / unroll / array partition / dataflow with their II or latency target and reason; the HLS report checked after each change | pragmas copied without checking the achieved II |
| P-HLS-INTERFACE | **Explicit top-level interfaces**: AXI4-Lite control, AXI4 master, AXI4-Stream with documented widths | default interfaces the integrator has to guess |

## AI and machine learning

For model training and inference code — PyTorch, TensorFlow / Keras, scikit-learn, JAX
(the Manifest's AI / ML preset turns these on).
Sources: Google "Rules of Machine Learning" and the ML Test Score, scikit-learn "Common
pitfalls", the PyTorch and TensorFlow reproducibility notes, Model Cards (Mitchell et al.),
Datasheets for Datasets (Gebru et al.), the EU AI Act, KVKK / GDPR.

| id | principle | details |
|---|---|---|
| P-ML-REPRO | **Reproducible training**: seeds and deterministic flags, pinned dependencies; environment, data version and commit recorded per model | "it trained better last week" with no way to rebuild it |
| P-ML-SPLIT | **No data leakage**: split before any fitting; scalers / encoders fitted on training data only; group- or time-aware splits; the test set used once | `fit_transform` on the whole data set, tuning on the test set |
| P-ML-EVAL | **Honest evaluation**: metrics and a baseline chosen before training; variance or confidence intervals; per-slice and fairness metrics where people are affected | one accuracy number on one random split |
| P-ML-PIPELINE | **One preprocessing pipeline** shared by training and serving (scikit-learn Pipeline / ColumnTransformer, Keras preprocessing layers / tf.data, a torch transform module) | feature code copied into the serving service |
| P-ML-TRACK | **Tracked experiments**: parameters, metrics, artefacts, data version, commit (MLflow, Weights & Biases, TensorBoard) | results living only in notebook cells |
| P-ML-SERIAL | **Safe model files**: never load untrusted pickle / joblib / `torch.load(weights_only=False)`; prefer safetensors, ONNX, SavedModel / Keras v3; checksums | loading a downloaded `.pkl` |
| P-ML-DEVICE | **Device-agnostic code**: CPU / CUDA / MPS chosen at run time; batch size and precision configurable; memory and time budgets known | `.cuda()` hard-coded |
| P-ML-NOTEBOOK | **Notebooks for exploration**: production code in tested modules; notebooks committed without outputs or secrets | the training pipeline is a notebook |
| P-ML-CARD | **Model card and datasheet**: intended use, limits, training data, metrics, known biases | a model shipped without a stated purpose |
| P-ML-DATA-RIGHTS | **Data and model rights**: dataset and pretrained-model licences checked; personal data minimised and out of artefacts and logs; EU AI Act risk class recorded | scraped data of unknown licence, personal data in checkpoints |

The FPGA, HLS and ML rules are guidance for agents and review; such projects enforce them with their own tools in CI (Verilator / vendor
lint and CDC tools, simulation regressions, HLS reports; pytest, nbstripout, model and data
validation).
