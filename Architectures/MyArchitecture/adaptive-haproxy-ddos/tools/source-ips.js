'use strict';

// Assign real TCP source addresses for local Compose tests. HAProxy keys its
// stick table from the connection source; test labels/headers are not used as
// client IPs.
const os = require('node:os');
const { execFileSync } = require('node:child_process');

const DEFAULT_FIRST_ALIAS_OCTET = 201;

function netmaskPrefix(netmask) {
  return String(netmask).split('.').reduce((sum, octet) => {
    const bits = (Number.parseInt(octet, 10) >>> 0).toString(2).match(/1/g);
    return sum + (bits ? bits.length : 0);
  }, 0);
}

function assignSourceIps(count, targetHost, firstAliasOctet = Number(process.env.LAB_SOURCE_IP_START || DEFAULT_FIRST_ALIAS_OCTET)) {
  if (targetHost !== 'haproxy') {
    throw new Error('source-ips mode is restricted to the Compose network host "haproxy".');
  }
  if (!Number.isInteger(firstAliasOctet) || firstAliasOctet < 201 || firstAliasOctet > 254) {
    throw new Error('LAB_SOURCE_IP_START must be an integer from 201 through 254.');
  }
  if (!Number.isInteger(count) || count < 1 || firstAliasOctet + count - 1 > 254) {
    throw new Error(`Source range .${firstAliasOctet} supports at most ${255 - firstAliasOctet} clients.`);
  }

  let iface;
  for (const [name, addresses] of Object.entries(os.networkInterfaces())) {
    const address = addresses.find(addr => addr.family === 'IPv4' && !addr.internal);
    if (address) {
      iface = { name, ...address };
      break;
    }
  }
  if (!iface) throw new Error('No non-internal IPv4 interface found in the test container.');

  const prefix = netmaskPrefix(iface.netmask);
  if (prefix > 24) throw new Error(`Test network /${prefix} has no safe alias range.`);

  const octets = iface.address.split('.');
  const aliases = Array.from({ length: count }, (_, index) =>
    `${octets[0]}.${octets[1]}.${octets[2]}.${firstAliasOctet + index}`
  );

  for (const ip of aliases) {
    try {
      execFileSync('ip', ['-4', 'addr', 'add', `${ip}/${prefix}`, 'dev', iface.name], {
        stdio: 'ignore'
      });
    } catch (error) {
      // Allow an already-assigned alias, but fail if NET_ADMIN is missing or
      // another address conflict occurred.
      let existing = '';
      try {
        existing = execFileSync('ip', ['-o', '-4', 'addr', 'show', 'dev', iface.name], {
          encoding: 'utf8'
        });
      } catch {
        // Keep the original ip command error for the message below.
      }
      const escaped = ip.replaceAll('.', '\\.');
      if (!new RegExp(`\\b${escaped}\\/${prefix}\\b`).test(existing)) {
        throw new Error(`Could not assign source IP ${ip}: ${error.message}`);
      }
    }
  }

  return aliases;
}

module.exports = { assignSourceIps };
