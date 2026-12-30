import os from 'node:os'

import type { Config } from '../../../types/hydrabase'

import { isLocalHost } from '../../networking/utils'

const getInterfaceAddresses = () => Object.values(os.networkInterfaces()).flatMap(addresses => addresses ?? []).filter(({ family }) => family === 'IPv4').map(({ address }) => address)

/**
 * The hostnames by which a peer at the address `source` can have reached this node, as far as the node knows.
 * Other networks use the same local addresses for other nodes, so those only count for peers in the network of this node.
 */
export const getOwnHostnames = ({ hostname, ip, port }: Config['node'], advertisedHostname?: string, source?: string): string[] => {
  const hosts = [hostname, ip]
  // A socket that listens on IPv6 too reports IPv4 addresses in this form.
  if (source !== undefined && isLocalHost(source.replace(/^::ffff:/iu, ''))) hosts.push('127.0.0.1', 'localhost', '[::1]', ...getInterfaceAddresses())
  return [...hosts.map(host => `${host}:${port}`), ...advertisedHostname === undefined ? [] : [advertisedHostname]]
}
