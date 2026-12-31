// Windows features reached through the PowerShell that ships with Windows: location and Windows Hello.
// Every script here is fixed text. Nothing typed by a person is ever put into one.
const { execFile } = require("node:child_process");

function powershell(script, timeout) {
  return new Promise((resolve, reject) => {
    const encoded = Buffer.from(`$ProgressPreference='SilentlyContinue'\n${script}`, "utf16le").toString("base64");
    const exe = `${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
    execFile(exe, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
      { timeout, windowsHide: true }, (err, stdout) => (err ? reject(err) : resolve(stdout.trim())));
  });
}

// ---------------------------------------------------------------- location

const LOCATION = `
Add-Type -AssemblyName System.Device
$w = New-Object System.Device.Location.GeoCoordinateWatcher([System.Device.Location.GeoPositionAccuracy]::High)
$w.Start($true)
$end = (Get-Date).AddSeconds(20)
while ((Get-Date) -lt $end -and $w.Permission -ne 'Denied' -and ($w.Status -ne 'Ready' -or $w.Position.Location.IsUnknown)) { Start-Sleep -Milliseconds 200 }
$l = $w.Position.Location
if ($w.Permission -eq 'Denied') { '{"error":"DENIED"}' }
elseif ($l.IsUnknown) { '{"error":"UNAVAILABLE"}' }
else {
  $a = $l.HorizontalAccuracy; if ([double]::IsNaN($a)) { $a = $null }
  @{ latitude = $l.Latitude; longitude = $l.Longitude; accuracy = $a; recorded_at_ms = $w.Position.Timestamp.ToUnixTimeMilliseconds() } | ConvertTo-Json -Compress
}
$w.Stop()
`;

/** { latitude, longitude, accuracy } or { error: "DENIED" | "UNAVAILABLE" }. Never throws. */
async function currentPosition() {
  if (process.platform !== "win32") return { error: "UNAVAILABLE" };
  try {
    const p = JSON.parse(await powershell(LOCATION, 35_000));
    if (p.error || (Number.isFinite(p.latitude) && Number.isFinite(p.longitude))) return p;
  } catch { /* fall through */ }
  return { error: "UNAVAILABLE" };
}

// ---------------------------------------------------------------- Windows Hello (fingerprint, face or PIN)

const HELLO = `
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[void][Windows.Security.Credentials.UI.UserConsentVerifier,Windows.Security.Credentials.UI,ContentType=WindowsRuntime]
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function Start-Op($op, $type) { $asTask.MakeGenericMethod($type).Invoke($null, @($op)) }
`;

const HELLO_CHECK = `${HELLO}
$t = Start-Op ([Windows.Security.Credentials.UI.UserConsentVerifier]::CheckAvailabilityAsync()) ([Windows.Security.Credentials.UI.UserConsentVerifierAvailability])
[void]$t.Wait(10000)
"$($t.Result)"
`;

// The Windows prompt can open behind the app, where a screen reader would not find it, so it is brought to the front.
const HELLO_ASK = `${HELLO}
Add-Type -Name Win -Namespace EF -MemberDefinition '
[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern System.IntPtr FindWindow(string c, string n);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(System.IntPtr h);'
$t = Start-Op ([Windows.Security.Credentials.UI.UserConsentVerifier]::RequestVerificationAsync('Unlock Eastward Farms')) ([Windows.Security.Credentials.UI.UserConsentVerificationResult])
$raised = $false
while (-not $t.IsCompleted) {
  if (-not $raised) {
    $h = [EF.Win]::FindWindow('Credential Dialog Xaml Host', $null)
    if ($h -ne [System.IntPtr]::Zero) { [void][EF.Win]::SetForegroundWindow($h); $raised = $true }
  }
  Start-Sleep -Milliseconds 100
}
"$($t.Result)"
`;

async function helloAvailability() {
  if (process.platform !== "win32") return "NotWindows";
  try { return (await powershell(HELLO_CHECK, 25_000)) || "Unknown"; } catch { return "Error"; }
}

/** Returns "Verified" or the reason it did not work. */
async function askHello() {
  if (process.platform !== "win32") return "NotWindows";
  try { return (await powershell(HELLO_ASK, 180_000)) || "Unknown"; } catch { return "Error"; }
}

module.exports = { currentPosition, helloAvailability, askHello };
