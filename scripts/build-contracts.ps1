$ErrorActionPreference = "Stop"

$gnuBin = Join-Path $HOME ".rustup\toolchains\stable-x86_64-pc-windows-gnu\lib\rustlib\x86_64-pc-windows-gnu\bin"
$toolchainArgs = @()
if (Test-Path (Join-Path $gnuBin "self-contained")) {
  $env:Path = "$gnuBin\self-contained;$gnuBin;$env:Path"
  $toolchainArgs = @("+stable-x86_64-pc-windows-gnu")
}

$hasCargoConcordium = $null -ne (Get-Command cargo-concordium -ErrorAction SilentlyContinue)
$crates = @(
  @{ Path = "contracts/swarm-registry"; Name = "clearance_swarm_registry" },
  @{ Path = "contracts/cis2-teurq"; Name = "clearance_cis2_teurq" },
  @{ Path = "contracts/commit-reveal-escrow"; Name = "clearance_escrow" },
  @{ Path = "contracts/sybil-reputation"; Name = "clearance_reputation" }
)

New-Item -ItemType Directory -Force -Path "contracts/dist" | Out-Null

if ($hasCargoConcordium) {
  foreach ($c in $crates) {
    Write-Host "Building $($c.Name) with cargo-concordium..."
    cargo concordium build `
      --manifest-path "$($c.Path)/Cargo.toml" `
      --out "contracts/dist/$($c.Name).wasm.v1" `
      --schema-out "contracts/dist/$($c.Name).schema.bin"
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  }
} else {
  Write-Host "Building wasm32-unknown-unknown release modules..."
  cargo @toolchainArgs build --workspace --target wasm32-unknown-unknown --release
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
