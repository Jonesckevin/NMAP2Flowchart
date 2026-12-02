export const NETWORK_EQUIPMENT_ICON_IDS = [
  'router',
  'switch',
  'firewall',
  'hub',
  'bridge',
  'wrouter',
  'ap',
  'repeater',
  'modem',
  'gateway',
  'balancer',
  'ids',
  'tap',
  'span-port',
  'panel',
] as const;

const NETWORK_EQUIPMENT_ICON_SET = new Set<string>(NETWORK_EQUIPMENT_ICON_IDS);

export function networkIcon3dId(iconId: string): string {
  return NETWORK_EQUIPMENT_ICON_SET.has(iconId) ? `${iconId}-3d` : iconId;
}

export function matchesDetectedIcon(iconId: string, detectedIconId: string): boolean {
  return iconId === detectedIconId || networkIcon3dId(iconId) === detectedIconId;
}

export function isNetworkEquipmentIcon(iconId: string): boolean {
  return NETWORK_EQUIPMENT_ICON_SET.has(iconId);
}
