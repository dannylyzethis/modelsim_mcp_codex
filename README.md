# ModelSim MCP Server

A local MCP server for ModelSim and Questa HDL simulation workflows in Codex.

## Available tools

- `modelsim_version` checks the simulator installation.
- `modelsim_create_library` creates and maps a logical library.
- `modelsim_compile` compiles ordered mixed-language source lists.
- `modelsim_run` runs a testbench and can produce a WLF waveform database.
- `modelsim_run_do_file` executes an existing `.do` script.
- `modelsim_read_transcript` reads the tail of a transcript or simulation log.

All child processes are launched directly without a shell. File paths are restricted to `MODELSIM_MCP_WORKSPACE`.

The `examples` directory contains a small SystemVerilog smoke test.

## Install and build

```powershell
cd "C:\Projects\modelsim-mcp-server"
npm.cmd install
npm.cmd run build
```

## Environment

This machine has a working ModelSim Intel FPGA Edition 10.5b installation under `C:\intelFPGA\18.1\modelsim_ase\win32aloem`. The newer Questa 2021.2 installation compiles HDL but currently cannot run simulations because its license checkout fails.

| Variable | Default |
| --- | --- |
| `MODELSIM_MCP_WORKSPACE` | Process working directory |
| `MODELSIM_VLIB` | `vlib` |
| `MODELSIM_VMAP` | `vmap` |
| `MODELSIM_VLOG` | `vlog` |
| `MODELSIM_VCOM` | `vcom` |
| `MODELSIM_VSIM` | `vsim` |

## Codex configuration

```toml
[mcp_servers.modelsim]
command = 'C:\Program Files\nodejs\node.exe'
args = ['C:\Projects\modelsim-mcp-server\dist\index.js']
cwd = 'C:\Projects'
tool_timeout_sec = 7200

[mcp_servers.modelsim.env]
MODELSIM_MCP_WORKSPACE = 'C:\Projects'
MODELSIM_VLIB = 'C:\intelFPGA\18.1\modelsim_ase\win32aloem\vlib.exe'
MODELSIM_VMAP = 'C:\intelFPGA\18.1\modelsim_ase\win32aloem\vmap.exe'
MODELSIM_VLOG = 'C:\intelFPGA\18.1\modelsim_ase\win32aloem\vlog.exe'
MODELSIM_VCOM = 'C:\intelFPGA\18.1\modelsim_ase\win32aloem\vcom.exe'
MODELSIM_VSIM = 'C:\intelFPGA\18.1\modelsim_ase\win32aloem\vsim.exe'
```
