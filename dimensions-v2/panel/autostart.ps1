param([Parameter(Mandatory)][string]$HomeDirectory,[switch]$Disable)
$ErrorActionPreference='Stop'
$scriptFile=(Resolve-Path -LiteralPath (Join-Path $HomeDirectory 'watch.mjs')).Path
$task='TSWeb-Dimensions-'+(Get-FileHash -LiteralPath (Join-Path $HomeDirectory 'service.json')).Hash.Substring(0,12)
if($Disable){Unregister-ScheduledTask -TaskName $task -Confirm:$false;return}
$action=New-ScheduledTaskAction -Execute (Get-Command node.exe).Source -Argument ('"'+$scriptFile+'"') -WorkingDirectory (Split-Path $scriptFile)
$user=[System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$trigger=New-ScheduledTaskTrigger -AtLogOn -User $user
$settings=New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $task -Trigger $trigger -Action $action -Settings $settings -User $user -RunLevel Limited
