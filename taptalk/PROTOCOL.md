# Wire protocol v1

All messages are JSON text with a `t` (type) field. `id` is a random per-tab peer id.

## WebSocket: client -> relay
| t | fields | meaning |
|---|---|---|
| `join` | `v, room, id, name, channel` | first message on every (re)connect |
| `hb` | `ts` | every 3 s |
| `presence` | `channel, busy` | channel change, or in a video call |
| `signal` | `to, data` | WebRTC negotiation, forwarded as-is |
| `app` | `to, data` | video call control, forwarded as-is |
| `floor_req` | `channel, txId` | ask to transmit |
| `floor_release` | `txId` | stop transmitting |
| `leave` | | intentional disconnect |

## WebSocket: relay -> client
| t | fields |
|---|---|
| `welcome` | `peers[], floors[], hostIps[], port, tls, maxTxMs` |
| `hb_ack` | `ts` |
| `peer_join`, `peer_update` | `peer: {id,name,channel,busy}` |
| `peer_leave` | `id` |
| `signal`, `app` | `from, data` |
| `floor_grant` | `txId, channel` |
| `floor_deny` | `txId, holder: {id,name,channel}` |
| `floor` | `state: "lock"/"release", txId, id, name, channel` |
| `error` | `code, msg` |

`peer = {id, name, channel: "ALL"|"CH-01".."CH-08", busy}`

### `signal.data`
`{pc: "mesh"|"call", connId, kind: "offer"|"answer", sdp}`
`{pc, connId, kind: "ice", candidate}`
`{pc: "mesh", kind: "reoffer"}` (answerer asks the offerer to rebuild a failed link)

### `app.data`
`video_invite`, `video_accept`, `video_decline {reason}`, `video_hangup`, each with `callId`.

## RTCDataChannel "ctl" (peer to peer)
| t | fields |
|---|---|
| `ping` / `pong` | `ts` (the RTT shown in the peer list) |
| `floor_lock` / `floor_release` | `txId, channel, name` |

## Floor rules
The relay is the only arbiter, so two simultaneous presses cannot both win.
A channel is busy if someone holds it, or holds `ALL`. `ALL` is busy if anyone holds any channel.
The `floor_lock` on the DataChannel is a fast UI hint; the relay's `floor` message is authoritative.
The client releases at 45 s; the relay enforces 46 s.

## Who hears a transmission
`CH-n`: peers tuned to `CH-n`. `ALL`: everyone. Peers tuned to `ALL` hear only `ALL` broadcasts.
The sender attaches its mic track only to those peers (`replaceTrack`), and detaches it afterwards.
