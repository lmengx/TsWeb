import RoutingInformation from './routinginformation.js';

interface ChangeServerOptions {
    preventSpawnOnJoin?: boolean;
    extraJoinInformation?: string;
    routingInformation?: RoutingInformation;
    skipClearingReconnect?: boolean;
    // Host-owned isolated terrain; finish the normal cleanup without opening TCP.
    virtualWorld?: () => void;
}

export default ChangeServerOptions;
