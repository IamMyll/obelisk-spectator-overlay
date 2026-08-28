# Runs the deep-hunt post-script headlessly against the obelisk Ghidra project.
# The project must not be open in the Ghidra GUI (the lock is exclusive).
param(
    [string]$Ghidra = "C:\ghidra\ghidra_12.1.2_PUBLIC",
    [string]$ProjectDir = "C:\ghidra-projects",
    [string]$ProjectName = "obelisk",
    [string]$Report = "$PSScriptRoot\out\deep-hunt-report.md"
)

New-Item -ItemType Directory -Force (Split-Path $Report) | Out-Null

& "$Ghidra\support\analyzeHeadless.bat" $ProjectDir $ProjectName `
    -process "AoMRT_s.exe" `
    -noanalysis `
    -readOnly `
    -scriptPath "$PSScriptRoot\scripts" `
    -postScript DeepHuntStats.java $Report

exit $LASTEXITCODE
