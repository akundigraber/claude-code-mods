// Where the tunnel stands: up (an ssh of ours listens on the port), the mocks the server lists, and what last happened.
export type Tunnel = {
  up: boolean
  pid?: number
  // Something else holds the port: its name.
  other?: string
  files: string[]
  checkedAt: number
  note?: string
}

declare module 'claude-code' {
  interface PluginState {
    'ssh-tunnel': { tunnel: Tunnel }
  }
}
