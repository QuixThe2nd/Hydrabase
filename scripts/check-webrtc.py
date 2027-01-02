"""Linux only. Run under unshare -rn; even the bridge gets a new, unrouted namespace."""

import argparse
import http.client
import json
import os
import signal
import socket
import struct
import subprocess
import time

# Public-shaped host candidates for production ICE filtering. Never put these on a host link.
IP = {'A': '11.0.0.1', 'B': '11.0.0.2', 'C': '11.0.0.3'}
PORT = 4545
BROKER = f'{IP["C"]}:{PORT}'
LINKS = [('A', 'B'), ('B', 'A'), ('C', 'A'), ('C', 'B')]


def check(condition, message):
    if not condition:
        raise AssertionError(message)


def new_network():
    os.unshare(os.CLONE_NEWNET)
    return os.open('/proc/self/ns/net', os.O_RDONLY)


def command(*args):
    return subprocess.check_output(args, text=True).strip()


def network(no_firewall):
    bridge = new_network()
    command('ip', 'link', 'add', 'lan', 'type', 'bridge')
    command('ip', 'link', 'set', 'lan', 'up')
    namespaces = {}
    for name, ip in IP.items():
        namespaces[name] = new_network()
        command('ip', 'link', 'set', 'lo', 'up')
        command('ip', 'link', 'add', 'rtc0', 'type', 'veth', 'peer', 'name', name)
        command('ip', 'link', 'set', name, 'netns', f'/proc/{os.getpid()}/fd/{bridge}')
        command('ip', 'addr', 'add', f'{ip}/24', 'dev', 'rtc0')
        command('ip', 'link', 'set', 'rtc0', 'up')
        os.setns(bridge, os.CLONE_NEWNET)
        command('ip', 'link', 'set', name, 'master', 'lan', 'up')
    for name, namespace in namespaces.items():
        os.setns(namespace, os.CLONE_NEWNET)
        print(name, os.readlink('/proc/self/ns/net'), command('ip', 'route'))
        if name == 'C' or no_firewall:
            continue
        other = IP['B' if name == 'A' else 'A']
        command('nft', f'''table inet rtc {{
            chain inbound {{
                type filter hook input priority filter;
                iifname != lo tcp dport {PORT} counter drop
                iifname != lo udp dport {PORT} counter drop
                ip saddr {other} udp dport != {PORT} counter
            }}
        }}''')
        print(command('nft', 'list', 'table', 'inet', 'rtc'))
    return namespaces


def counters(namespace):
    os.setns(namespace, os.CLONE_NEWNET)
    chain = json.loads(command('nft', '-j', 'list', 'chain', 'inet', 'rtc', 'inbound'))
    return [expr['counter']['packets'] for item in chain['nftables'] if 'rule' in item
            for expr in item['rule']['expr'] if 'counter' in expr]


def probe(host):
    # A successful TCP handshake is already a failure on a blocked WS/HTTP port.
    with socket.socket() as sock:
        sock.settimeout(0.4)
        try:
            sock.connect((host, PORT))
        except TimeoutError:
            tcp = False
        else:
            sock.sendall(b'GET /auth HTTP/1.0\r\nHost: test\r\n\r\n')
            response = http.client.HTTPResponse(sock)
            response.begin()
            check(response.status == 200, response.status)
            auth = json.loads(response.read())
            check(auth['hostname'] == f'{host}:{PORT}', 'wrong advertised listener')
            tcp = auth['address']
    # BEP 29 ST_SYN: require ST_STATE for our connection ID, not just a bound socket.
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as udp:
        udp.settimeout(0.4)
        udp.connect((host, PORT))
        cid = udp.getsockname()[1]
        udp.send(struct.pack('!BBHIIIHH', 0x41, 0, cid, 0, 0, 65536, 1, 0))
        try:
            packet = udp.recv(1500)
        except TimeoutError:
            return tcp, False
        check(packet[:4] == struct.pack('!BBH', 0x21, 0, cid), 'invalid uTP reply')
        return tcp, True


def verify_links(namespaces, accounts, no_firewall):
    for target in 'AB':
        os.setns(namespaces[target], os.CLONE_NEWNET)
        local = probe(IP[target])
        print(target, 'local advertised IP /auth, uTP STATE:', local)
        check(local == (accounts[target], True), 'listener control failed')
    reachable = []
    for source, target in LINKS:
        if not no_firewall:
            tcp, udp, _ = counters(namespaces[target])
        os.setns(namespaces[source], os.CLONE_NEWNET)
        result = probe(IP[target])
        print(f'{source} -> {target}:{PORT} /auth, uTP STATE:', result)
        if result != (False, False):
            reachable.append((source, target))
        if not no_firewall:
            new_tcp, new_udp, _ = counters(namespaces[target])
            print(f'{target} drops TCP {tcp}->{new_tcp}, UDP {udp}->{new_udp}')
            check(new_tcp > tcp and new_udp > udp, 'missing firewall drops')
    check(not reachable, f'inbound listeners reachable: {reachable}')


def ask(driver, request):
    print(request, file=driver.stdin, flush=True)
    answer = driver.stdout.readline().strip()
    check(answer, f'driver {driver.pid} closed during {request}')
    return answer


def stop(drivers, name):
    driver = drivers[name]
    check(ask(driver, 'stop') == 'exit 0' and driver.wait(timeout=12) == 0, f'{name} shutdown failed')
    print(name, 'exit 0')


def peers(drivers, name, expected):
    deadline = time.monotonic() + 25
    while True:
        actual = json.loads(ask(drivers[name], 'peers'))
        print(name, actual)
        if sorted((p['hostname'], p['type']) for p in actual) == sorted(expected):
            return
        check(time.monotonic() < deadline, f'{name} expected {expected}')


def scenario(namespaces, drivers, no_firewall):
    print('Bun', command('bun', '--version'))
    accounts = {}
    for name, ip in IP.items():
        os.setns(namespaces[name], os.CLONE_NEWNET)
        drivers[name] = subprocess.Popen(
            ['bun', 'src/backend/testing/rtcLinux.ts', name, ip, BROKER, str(PORT),
             *(f'http://{addr}:{PORT}' for addr in IP.values())],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, start_new_session=True)
        accounts[name] = drivers[name].stdout.readline().strip()
        check(accounts[name].startswith('0x'), f'{name} driver failed')
    print('accounts', accounts)
    for name, other in [('C', '-'), ('A', accounts['B']), ('B', accounts['A'])]:
        check(ask(drivers[name], other) == 'ready', f'{name} startup failed')
        print(name, 'started')
    verify_links(namespaces, accounts, no_firewall)
    alice, bob = accounts['A'] + ':0', accounts['B'] + ':0'
    peers(drivers, 'C', [(alice, 'SERVER'), (bob, 'SERVER')])
    peers(drivers, 'A', [(BROKER, 'CLIENT'), (bob, 'RTC')])
    peers(drivers, 'B', [(BROKER, 'CLIENT'), (alice, 'RTC')])
    stop(drivers, 'C')
    peers(drivers, 'A', [(bob, 'RTC')])
    peers(drivers, 'B', [(alice, 'RTC')])
    check(ask(drivers['B'], 'searches') == '0', 'fixture used before search')
    before = {name: counters(namespaces[name])[2] for name in 'AB'}
    print('A search:', ask(drivers['A'], 'search'))
    check(ask(drivers['B'], 'searches') == '1', 'B did not answer exactly once')
    print('B TMDB searches 0 -> 1')
    for name in 'AB':
        after = counters(namespaces[name])[2]
        print(f'{name} non-listener UDP from counterpart during search: {before[name]}->{after}')
        check(after > before[name], 'missing direct UDP traffic')
    verify_links(namespaces, accounts, no_firewall)
    peers(drivers, 'A', [(bob, 'RTC')])
    peers(drivers, 'B', [(alice, 'RTC')])
    stop(drivers, 'A')
    peers(drivers, 'B', [])
    stop(drivers, 'B')


def abort(*_):
    raise SystemExit('interrupted or timed out')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--no-firewall', action='store_true', help='negative control: must fail')
    args = parser.parse_args()
    signal.signal(signal.SIGALRM, abort)
    signal.signal(signal.SIGTERM, abort)
    signal.alarm(75)
    drivers = {}
    try:
        scenario(network(args.no_firewall), drivers, args.no_firewall)
    finally:
        for driver in drivers.values():
            if driver.poll() is None:
                driver.stdin.close()
                try:
                    driver.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    os.killpg(driver.pid, signal.SIGKILL)
                    driver.wait()
