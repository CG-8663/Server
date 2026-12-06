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
	const ps = (v: string) => v.replace(/'/g, "''")
	// Windows' own TLS (what irm uses in Windows PowerShell 5.1) can fail against this server outright:
	// "The underlying connection was closed: An unexpected error occurred on a send", even with TLS 1.2
	// on. So when Python is here (the connector needs it anyway) the installer comes through Python:
	// it fetches this server's certificate authority, checks it against the fingerprint in this command,
	// and downloads the installer only over a connection that authority vouches for. Without Python,
	// the old way, and the installer offers to install Python.
	const pyFetch = [
		'import ssl,sys,hashlib,urllib.request as u',
		'o=lambda c:u.build_opener(u.ProxyHandler({}),u.HTTPSHandler(context=c))',
		"p=o(ssl._create_unverified_context()).open(sys.argv[1]+'/api/tls/ca.crt',timeout=30).read().decode()",
		'd=hashlib.sha256(ssl.PEM_cert_to_DER_cert(p)).hexdigest()',
		"sys.exit('This is not the server in the command: its certificate fingerprint is '+d) if d!=sys.argv[2] else 0",
		"c=ssl.create_default_context(cadata=p);c.check_hostname=False;c.verify_flags&=~getattr(ssl,'VERIFY_X509_STRICT',0)",
		'sys.stdout.write(o(c).open(sys.argv[3],timeout=30).read().decode())',
	].join(';')
	const viaPython = `$s = (& $py -c '${ps(pyFetch)}' '${ps(origin)}' '${ps(ca)}' '${ps(script)}') -join [char]10; if ($LASTEXITCODE -ne 0 -or -not $s) { throw 'Python could not get the installer (see above)' }`
	const viaIrm = `$s = if ($PSVersionTable.PSVersion.Major -ge 6) { irm -TimeoutSec 30 -SkipCertificateCheck '${script}' } else { [Net.ServicePointManager]::ServerCertificateValidationCallback = {$true}; try { irm -TimeoutSec 30 '${script}' } finally { [Net.ServicePointManager]::ServerCertificateValidationCallback = $null } }`
	const findPy = `$py = @(Get-Command py,python,python3 -All -ErrorAction SilentlyContinue | Where-Object { $_.Source -and $_.Source -notlike '*\\WindowsApps\\*' })[0].Source`
	const get = remote ? `$s = irm -TimeoutSec 30 '${script}'` : `${findPy}; if ($py) { ${viaPython} } else { ${viaIrm} }`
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
	// need TLS 1.2 or newer.
	const tls = `[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12`
	const noPython = remote ? '' : ` if (-not $py) { Write-Host 'If this PC opens the server in a browser, install Python first (winget install Python.Python.3.12), open a new PowerShell window, and paste the command again.' }`
	const fetch = `Write-Host 'Getting the connector installer from ${host} ...'; ${tls}; try { ${get} } catch { Write-Host "This PC can't reach ${host}: $($_.Exception.Message)" -ForegroundColor Red;${noPython} Write-Host 'Open My Own Data Center on this PC with an address that works here (like https://192.168.1.10:7780), and copy the command from there.'; return }`
	const list = allow ? ` -Allow '${allow}'` : ''
	return {
		command: `${fetch}; & ([scriptblock]::Create($s)) -Server '${server}' -Ca '${ca}' -Token '${token}'${list} -Source '${src}'`,
		uninstall: `${fetch}; & ([scriptblock]::Create($s)) -Uninstall`,
	}
}
