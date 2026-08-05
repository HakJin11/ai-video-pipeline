param(
  [Parameter(Mandatory=$true)][string]$TextFile,
  [Parameter(Mandatory=$true)][string]$VoiceName,
  [Parameter(Mandatory=$true)][string]$OutFile,
  [int]$Rate = 0
)

# Windows 내장 SAPI 음성 합성.
# TextFile은 UTF-8로 저장된 대사 한 줄이다. 콘솔 인코딩 문제를 피하려고
# 텍스트를 인자로 직접 넘기지 않고 파일로 주고받는다.

Add-Type -AssemblyName System.Speech

$text = Get-Content -Path $TextFile -Raw -Encoding UTF8
if ([string]::IsNullOrWhiteSpace($text)) {
    Write-Error "텍스트가 비어 있습니다: $TextFile"
    exit 1
}

$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer

try {
    $synth.SelectVoice($VoiceName)
} catch {
    $available = ($synth.GetInstalledVoices() | ForEach-Object { $_.VoiceInfo.Name }) -join ', '
    Write-Error "'$VoiceName' 음성을 찾을 수 없습니다. 설치된 음성: $available"
    exit 1
}

if ($Rate -ne 0) {
    $synth.Rate = [Math]::Max(-10, [Math]::Min(10, $Rate))
}

$outDir = Split-Path -Path $OutFile -Parent
if (-not (Test-Path $outDir)) {
    New-Item -ItemType Directory -Path $outDir -Force | Out-Null
}

$synth.SetOutputToWaveFile($OutFile)
$synth.Speak($text)
$synth.SetOutputToDefaultAudioDevice()
$synth.Dispose()

Write-Output "OK"
