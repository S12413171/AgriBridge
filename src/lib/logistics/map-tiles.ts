const defaultTileUrl = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png'
const defaultAttribution = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'

export interface MapTileConfiguration {
  url: string
  attribution: string
}

export function getMapTileConfiguration(
  url = process.env.NEXT_PUBLIC_MAP_TILE_URL,
  attribution = process.env.NEXT_PUBLIC_MAP_TILE_ATTRIBUTION,
): MapTileConfiguration {
  return {
    url: typeof url === 'string' && url.trim() ? url.trim() : defaultTileUrl,
    attribution: typeof attribution === 'string' && attribution.trim()
      ? attribution.trim()
      : defaultAttribution,
  }
}
