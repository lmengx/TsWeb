import { createHash } from 'node:crypto'

// TerrariaApi.Server hashes the exact 36 UTF-8 bytes of a D-format GUID and
// stores uppercase SHA-512 in TSPlayer.UUID / Users.UUID. Wire bytes stay raw.
export function accountUuid(value) {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    ? createHash('sha512').update(value, 'utf8').digest('hex').toUpperCase()
    : value
}
