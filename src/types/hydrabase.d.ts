export interface ApiPeer {
  address: `0x${string}`
  announcedBy?: `0x${string}`[]
  auth?: PeerAuthInfo
  connection: Connection | undefined
  knownPlugins?: string[]
}

export interface Config {
  apiKey: string | undefined
  bootstrapPeers: string
  dht: {
    bootstrapNodes: string
    reannounce: number
    requireReady: boolean
    roomSeed: string
  }
  formulas: {
    finalConfidence: string
    pluginConfidence: string
  }
  node: {
    bio?: string
    connectMessage: string
    hostname: string
    ip: string
    listenAddress: string
    port: number
    preferTransport: 'TCP' | 'UTP'
    username: string
  }
  rpc: {
    prefix: string
  }
  soulIdCutoff: number
  telemetry: boolean
  upnp: {
    reannounce: number
    ttl: number
  }
}

export interface Connection {
  address: `0x${string}`
  announcedHostnames: `${string}:${number}`[]
  bio?: string | undefined
  confidence: number
  connectionCount: number
  connections: `0x${string}`[]
  hostname: `${string}:${number}`
  lastPongedPingSentAt?: number
  latency: number
  lifetimeDL: number
  lifetimeUL: number
  lookupTime: number
  plugins: string[]
  totalDL: number
  totalUL: number
  type: 'CLIENT' | 'RTC' | 'SERVER' | 'UTP'
  uptime: number
  userAgent: string
  username: string
  votes: Votes
}

export type ConnectionType = Connection['type']

export interface EventEntry {
  lv: string
  m: string
  stack?: string
  t: string
}

export type FilterState = 'all' | 'connected' | 'disconnected'

export interface Identity {
  address: `0x${string}`
  bio: string | undefined
  hostname: `${string}:${number}`
  plugins: string[]
  userAgent: string
  username: string
}

export interface LogEvent {
  lv: string
  m: string
  stack?: string
}

export type MessageReadState = Record<string, number>

export interface NodeStats {
  dhtNodes: string[]
  peers: {
    known: ApiPeer[]
    plugins: string[]
    pluginVotes: VotesByPlugin
    votes: Votes
  }
  self: {
    address: `0x${string}`
    hostname: string
    nodeStartTime: number
    plugins: string[]
    pluginVotes: VotesByPlugin
    votes: Votes
  }
}

export interface PartialNodeStats {
  dhtNodes?: NodeStats['dhtNodes']
  peers?: Partial<NodeStats['peers']>
  self?: Partial<NodeStats['self']>
}

export interface PeerAuthInfo {
  bio?: string | undefined
  hostname: `${string}:${number}`
  userAgent: string
  username: string
}

export interface PeerConnectionAttempt {
  error?: PeerConnectionError
  hostname: `${string}:${number}`
  nonce: number
  startedAt: number
  state: 'failed' | 'pending'
  timedOut?: boolean
}

export interface PeerConnectionError {
  hostname: `${string}:${number}`
  message: string
  stack: string
  status: number
}

export interface PeerStats {
  address: `0x${string}`
  peerPlugins: string[]
  sharedPlugins: string[]
  totalMatches: number
  totalMismatches: number
  votes: Votes
}

export interface PeerWithCountry extends Omit<ApiPeer, 'connection'> {
  activity: number[]
  /** A web page measures only part of what a node does. */
  connection: (Partial<Connection> & Pick<Connection, 'address' | 'lookupTime' | 'plugins' | 'totalDL' | 'totalUL' | 'type' | 'uptime' | 'userAgent' | 'username'>) | undefined
  /** Missing in a web page, which would have to ask an outside service about its peers. */
  country?: string
}

export interface PluginAccuracy {
  match: number
  mismatch: number
  plugin_id: string
}

export interface RuntimeConfigEnvVar {
  aliases: string[]
  env: string
  path: string
}

export interface RuntimeConfigPatch {
  apiKey?: string
  bootstrapPeers?: string
  dht?: Partial<Config['dht']>
  formulas?: Partial<Config['formulas']>
  node?: Partial<Config['node']>
  rpc?: Partial<Config['rpc']>
  soulIdCutoff?: number
  telemetry?: Config['telemetry']
  upnp?: Partial<Config['upnp']>
}

export interface RuntimeConfigSnapshot {
  active: Config
  configurableEnvVars: RuntimeConfigEnvVar[]
  desired: Config
  envLockedPaths: string[]
  liveUpdatePaths: string[]
  pendingRestartPaths: string[]
}

export interface RuntimeConfigUpdate {
  config: RuntimeConfigPatch
}

export interface Socket {
  readonly accountOnly?: boolean
  /** What was sent before still arrives, unless the peer is `unresponsive`: then a connection that would wait for it ends at once. */
  readonly close: (reason?: 'unresponsive') => void
  readonly identity: Identity
  readonly onClose: (handler: () => void) => void
  readonly onMessage: (handler: (message: string) => void) => void
  readonly rtcRole?: 'broker' | 'client' | 'direct' | undefined
  readonly send: (message: string) => void
}

export interface StatsPulseBundle {
  history: StatsPulsePayload[]
  latest: StatsPulsePayload
}

export interface StatsPulsePayload {
  intervalMs: number
  timestamp: string
  totalDL: number
  totalUL: number
}

export interface StatsVotesPayload {
  peers: Pick<NodeStats['peers'], 'plugins' | 'pluginVotes' | 'votes'>
  self: Pick<NodeStats['self'], 'pluginVotes' | 'votes'>
}

export interface Votes {
  albums: number
  artists: number
  tracks: number
}

export type VotesByPlugin = Record<string, Votes>

export type WsState = 'closed' | 'connecting' | 'error' | 'open'
