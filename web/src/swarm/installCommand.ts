// The command a guest pastes. A GitHub install is a raw URL. A copy installed from a
// directory on this computer is not: curl rejects it with "No host present". That guest
// downloads the connector from this server instead.
const HTTPS_BASE = /^https:\/\/[^/?#\s]+/i

export function connectorInstallCommand({
	source,
	server,
	ca,
	token,
	allow,
}: {
	source: string
	server: string
	ca: string
	token: string
	allow: string
}): {command: string; uninstall: string} {
	const given = source.trim().replace(/\/+$/, '')
	const remote = HTTPS_BASE.test(given)
	const origin = server.replace(/\/+$/, '')
	const src = remote ? given : `${origin}/api/connector`
	const script = remote ? `${src}/main/connector/install.sh` : `${src}/install.sh`
	const curl = remote ? 'curl -fsSL' : 'curl -fsSLk'
	const list = allow ? ` --allow ${allow}` : ''
	return {
		command: `${curl} ${script} | bash -s -- --server ${server} --ca ${ca} --token ${token}${list} --source ${src}`,
		uninstall: `${curl} ${script} | bash -s -- --uninstall`,
	}
}

// The same for Windows, pasted into PowerShell. Like curl -k above, fetching the installer from
// this server skips the certificate check; the installer then checks the server certificate
// against the fingerprint in the command before it trusts anything else.
export function connectorInstallCommandWindows({
	source,
	server,
	ca,
	token,
	allow,
}: {
	source: string
	server: string
	ca: string
	token: string
	allow: string
}): {command: string; uninstall: string} {
	const given = source.trim().replace(/\/+$/, '')
	const remote = HTTPS_BASE.test(given)
	const origin = server.replace(/\/+$/, '')
	const src = remote ? given : `${origin}/api/connector`
	const script = remote ? `${src}/main/connector/install.ps1` : `${src}/install.ps1`
	const get = remote
		? `irm -TimeoutSec 30 '${script}'`
		: `if ($PSVersionTable.PSVersion.Major -ge 6) { irm -TimeoutSec 30 -SkipCertificateCheck '${script}' } else { [Net.ServicePointManager]::ServerCertificateValidationCallback = {$true}; try { irm -TimeoutSec 30 '${script}' } finally { [Net.ServicePointManager]::ServerCertificateValidationCallback = $null } }`
	// Says what it's doing straight away, gives up after 30 seconds instead of waiting on an address this
	// PC can't reach, and says what to do then.
	const host = (() => {
		try {
			return new URL(remote ? script : origin).host
		} catch {
			return origin
		}
	})()
	// Windows PowerShell 5.1 offers only TLS 1.0/1.1 unless told otherwise; this server (and GitHub)
	// need TLS 1.2 or newer ("The underlying connection was closed: An unexpected error occurred on a send").
	const tls = `[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12`
	const fetch = `Write-Host 'Getting the connector installer from ${host} ...'; ${tls}; try { $s = ${get} } catch { Write-Host "This PC can't reach ${host}: $($_.Exception.Message)" -ForegroundColor Red; Write-Host 'Open My Own Data Center on this PC with an address that works here (like https://192.168.1.10:7780), and copy the command from there.'; return }`
	const list = allow ? ` -Allow '${allow}'` : ''
	return {
		command: `${fetch}; & ([scriptblock]::Create($s)) -Server '${server}' -Ca '${ca}' -Token '${token}'${list} -Source '${src}'`,
		uninstall: `${fetch}; & ([scriptblock]::Create($s)) -Uninstall`,
	}
}
