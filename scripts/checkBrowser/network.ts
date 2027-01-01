/* eslint-disable no-bitwise */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

/** Shaped like a public address, but this network is not connected to any other. */
export const PUBLIC_IP = '11.0.0.100'
const STUN_PORT = 3478
export const STUN = `stun:${PUBLIC_IP}:${STUN_PORT}`

const cleanups: (() => unknown)[] = []
export const atEnd = (cleanup: () => unknown) => { cleanups.push(cleanup) }
export const cleanUp = async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() }

const run = async (command: string, network = process.pid) => {
  const child = Bun.spawn(['nsenter', '--target', String(network), '--net', 'sh', '-ec', command], { stderr: 'inherit', stdout: 'ignore' })
  assert.equal(await child.exited, 0, command)
}

/** Returns the process that keeps the network alive. */
const createNetwork = async () => {
  const child = Bun.spawn(['unshare', '--net', 'sh', '-c', 'echo ready; exec sleep infinity'], { stdout: 'pipe' })
  atEnd(() => child.kill())
  await child.stdout.getReader().read()
  return child.pid
}

/** Turns the network of this process into the public one. */
export const startInternet = async () => {
  const routes = (await readFile('/proc/net/route', 'utf8')).trim().split('\n').slice(1)
  assert.deepEqual(routes, [], 'This needs a network of its own: unshare -rn bun scripts/check-browser.ts')
  await run(`
    ip link set lo up
    ip link add lan type bridge
    ip addr add ${PUBLIC_IP}/24 dev lan
    ip link set lan up`)
}

/** A private network behind a router that, like those at home, lets nothing in that was not asked for. */
export const createHome = async (id: number) => {
  const [home, router] = await Promise.all([createNetwork(), createNetwork()])
  await run(`
    ip link add wan netns ${router} type veth peer name home${id}
    ip link set home${id} master lan up
    ip link add eth0 netns ${home} type veth peer name home netns ${router}`)
  await run(`
    ip addr add 11.0.0.${id}/24 dev wan
    ip addr add 192.168.${id}.1/24 dev home
    ip link set wan up
    ip link set home up
    sysctl -qw net.ipv4.ip_forward=1
    nft 'table ip router {
      chain out { type nat hook postrouting priority srcnat; oifname "wan" masquerade; }
      chain in { type filter hook input priority filter; iifname "wan" drop; }
    }'`, router)
  await run(`
    ip link set lo up
    ip addr add 192.168.${id}.2/24 dev eth0
    ip link set eth0 up
    ip route add default via 192.168.${id}.1`, home)
  return home
}

const COOKIE = 0x2112a442

/** Tells browsers the address and port that their router gave them (RFC 5389, only the binding request). */
export const startStun = async () => {
  const socket = await Bun.udpSocket({
    hostname: PUBLIC_IP,
    port: STUN_PORT,
    socket: {
      data: (self, request, port, address) => {
        if (request.length < 20 || request.readUInt16BE(0) !== 1 || request.readUInt32BE(4) !== COOKIE) return
        const response = Buffer.alloc(32)
        response.writeUInt16BE(0x0101, 0)
        response.writeUInt16BE(12, 2)
        request.copy(response, 4, 4, 20)
        response.writeUInt16BE(0x0020, 20)
        response.writeUInt16BE(8, 22)
        response.writeUInt8(1, 25)
        response.writeUInt16BE(port ^ (COOKIE >>> 16), 26)
        for (const [index, part] of address.split('.').entries()) response.writeUInt8(Number(part) ^ response.readUInt8(4 + index), 28 + index)
        self.send(response, port, address)
      },
    },
  })
  atEnd(() => { socket.close() })
}
