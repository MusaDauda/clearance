$ErrorActionPreference = "Stop"

$gnuBin = Join-Path $HOME ".rustup\toolchains\stable-x86_64-pc-windows-gnu\lib\rustlib\x86_64-pc-windows-gnu\bin"
$toolchainArgs = @()
if (Test-Path (Join-Path $gnuBin "self-contained")) {
  $env:Path = "$gnuBin\self-contained;$gnuBin;$env:Path"
  $toolchainArgs = @("+stable-x86_64-pc-windows-gnu")
}

$hasCargoConcordium = $null -ne (Get-Command cargo-concordium -ErrorAction SilentlyContinue)
if (-not $hasCargoConcordium) {
  throw "cargo-concordium is required to produce deployable .wasm.v1 modules and embedded schemas. Install the Concordium smart-contract tooling before building; plain cargo build only creates intermediate raw Wasm and must not be treated as a deployable artifact."
}

$crates = @(
  @{ Path = "contracts/swarm-registry"; Name = "clearance_swarm_registry" },
  @{ Path = "contracts/cis2-teurq"; Name = "clearance_cis2_teurq" },
  @{ Path = "contracts/commit-reveal-escrow"; Name = "clearance_escrow" },
  @{ Path = "contracts/sybil-reputation"; Name = "clearance_reputation" }
)

New-Item -ItemType Directory -Force -Path "contracts/dist" | Out-Null

foreach ($c in $crates) {
  Write-Host "Building $($c.Name) with cargo-concordium..."
  Push-Location -LiteralPath $c.Path
  try {
    cargo @toolchainArgs concordium build `
      --out "../dist/$($c.Name).wasm.v1" `
      --schema-out "../dist/$($c.Name).schema.bin"
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  } finally {
    Pop-Location
  }
}
