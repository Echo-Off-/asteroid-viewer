// Group ids match GROUPS in tools/update_data.py. Colours run outward from the
// Sun and are checked for colour-blind separation between neighbours.
// `camp` is where Jupiter's trojans gather, in degrees ahead of the planet.
export const GROUPS = [
  { key: 'near-earth', label: 'Near-Earth', singular: 'Near-Earth asteroid', color: '#d28e05' },
  { key: 'mars-crossing', label: 'Mars-crossing', singular: 'Mars-crossing asteroid', color: '#eb5a5a' },
  { key: 'main-belt', label: 'Main belt', singular: 'Main-belt asteroid', color: '#00a888' },
  { key: 'outer-belt', label: 'Outer belt', singular: 'Outer-belt asteroid', color: '#e07a3c' },
  { key: 'greek', label: 'Greek camp', singular: 'Jupiter trojan, Greek camp', color: '#e24d8b', camp: 60 },
  { key: 'trojan', label: 'Trojan camp', singular: 'Jupiter trojan, Trojan camp', color: '#9887ef', camp: -60 },
  { key: 'centaur', label: 'Centaurs', singular: 'Centaur', color: '#8f9d14' },
  { key: 'tno', label: 'Trans-Neptunian', singular: 'Trans-Neptunian object', color: '#338ced' },
  { key: 'comet', label: 'Comets', singular: 'Comet', color: '#dbe4f5' },
  { key: 'other', label: 'Unclassified', singular: 'Unclassified asteroid', color: '#8088a0' },
];
