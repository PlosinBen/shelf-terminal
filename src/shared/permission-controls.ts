/** Per-request presentation constraints; provider adapters retain enforcement. */
export interface PermissionPromptConstraints {
  defaultToDeny?: boolean;
  allowSession?: boolean;
}

export const PERMISSION_CONTROL_STRATEGIES = {
  SHELF: 'shelf',
  NATIVE: 'native',
} as const;

export type PermissionControlStrategy =
  typeof PERMISSION_CONTROL_STRATEGIES[keyof typeof PERMISSION_CONTROL_STRATEGIES];

export interface NativePermissionControlOption {
  value: string;
  displayName: string;
  description?: string;
  severity?: 'warning' | 'critical';
}

export interface NativePermissionControlDescriptor {
  label: string;
  description?: string;
  currentValue?: string;
  /** Display-only effective setting, e.g. a structured custom policy. */
  currentDisplayName?: string;
  options: NativePermissionControlOption[];
}

export type PermissionControlCapabilities =
  | { strategy: typeof PERMISSION_CONTROL_STRATEGIES.SHELF }
  | {
      strategy: typeof PERMISSION_CONTROL_STRATEGIES.NATIVE;
      mode?: NativePermissionControlDescriptor;
      permission?: NativePermissionControlDescriptor;
      approval?: NativePermissionControlDescriptor;
    };

export const SHELF_PERMISSION_CONTROL = {
  strategy: PERMISSION_CONTROL_STRATEGIES.SHELF,
} as const satisfies PermissionControlCapabilities;
