const { rules, triggers, items, time, actions } = require('openhab');

const AUTO_OFF_SECONDS = 90;
const COLD_TEMP = 24.5;
const DARK_LUX = 35;

function setDecision(text) {
  items.getItem('Gateway_LastDecision').postUpdate(text);
  items.getItem('Local_Event_Log').postUpdate(text + ' @ ' + time.ZonedDateTime.now().toLocalTime().withNano(0));
}

function ensureDefaults() {
  const defaults = {
    Gateway_Mode: 'EDGE_ONLY',
    Gateway_LastDecision: 'SYSTEM_BOOT',
    Node_Health: 'OK',
    Local_Storage_Healthy: 'ON',
    Internet_Reachable: 'OFF',
    Offline_Mode: 'ON',
    Recovery_Sync_Requested: 'OFF',
    Motion_Hallway: 'OFF',
    Door_Contact: 'OFF',
    Light_Hallway: 'OFF',
    Ventilation: 'OFF',
    Alarm_Buzzer: 'OFF',
    Night_Light_Level: '0'
  };

  Object.keys(defaults).forEach(name => {
    const item = items.getItem(name);
    if (item.state == null || item.state.toString() === 'NULL' || item.state.toString() === 'UNDEF') {
      item.postUpdate(defaults[name]);
    }
  });

  if (items.getItem('Last_Backup_Time').state.toString() === 'NULL') {
    items.getItem('Last_Backup_Time').postUpdate(time.ZonedDateTime.now().minusHours(1).toString());
  }
}

rules.JSRule({
  name: 'Edge bootstrap and telemetry refresh',
  description: 'Ініціалізація локального режиму та емуляція телеметрії edge-пристрою',
  triggers: [
    triggers.SystemStartlevelTrigger(100),
    triggers.GenericCronTrigger('0 */20 * * * ?')
  ],
  execute: event => {
    ensureDefaults();

    const cpu = (8 + Math.random() * 18).toFixed(1);
    const ram = (560 + Math.random() * 190).toFixed(0);
    const ping = (3 + Math.random() * 12).toFixed(0);
    const temp = (22.2 + Math.random() * 4.3).toFixed(1);
    const humidity = (42 + Math.random() * 18).toFixed(0);
    const lux = Math.max(0, Math.round(8 + Math.random() * 90));

    items.getItem('CPU_Load').postUpdate(cpu);
    items.getItem('Memory_Usage').postUpdate(ram);
    items.getItem('MQTT_Roundtrip').postUpdate(ping);
    items.getItem('Temperature_LivingRoom').postUpdate(temp);
    items.getItem('Humidity_LivingRoom').postUpdate(humidity);
    items.getItem('Illumination_Hallway').postUpdate(lux);

    const storageOk = items.getItem('Local_Storage_Healthy').state.toString() === 'ON';
    items.getItem('Node_Health').postUpdate(storageOk ? 'OK' : 'DEGRADED');
    items.getItem('Gateway_Mode').postUpdate(items.getItem('Offline_Mode').state.toString() === 'ON' ? 'EDGE_ONLY' : 'LOCAL_ONLINE_RECOVERY');

    if (event.eventType === 'SystemStartlevelTriggerEvent') {
      setDecision('SYSTEM_BOOTSTRAP_COMPLETE');
    }
  }
});

rules.JSRule({
  name: 'Autonomous light control without cloud',
  description: 'Локальне рішення для освітлення коридору',
  triggers: [triggers.ItemStateChangeTrigger('Motion_Hallway', 'OFF', 'ON')],
  execute: () => {
    const lux = parseFloat(items.getItem('Illumination_Hallway').state.toString() || '0');
    const offline = items.getItem('Offline_Mode').state.toString() === 'ON';

    if (lux <= DARK_LUX) {
      items.getItem('Light_Hallway').sendCommand('ON');
      items.getItem('Night_Light_Level').sendCommand(offline ? '35' : '20');
      setDecision(offline ? 'OFFLINE_MOTION_LIGHT_ON' : 'MOTION_LIGHT_ON');

      actions.ScriptExecution.createTimer(time.ZonedDateTime.now().plusSeconds(AUTO_OFF_SECONDS), () => {
        if (items.getItem('Motion_Hallway').state.toString() === 'OFF') {
          items.getItem('Light_Hallway').sendCommand('OFF');
          items.getItem('Night_Light_Level').sendCommand('0');
          setDecision('LIGHT_TIMEOUT_OFF');
        }
      });
    } else {
      setDecision('MOTION_DETECTED_BUT_DAYLIGHT_IS_ENOUGH');
    }
  }
});

rules.JSRule({
  name: 'Ventilation edge control',
  description: 'Автономне керування вентиляцією без API та cloud',
  triggers: [
    triggers.ItemStateUpdateTrigger('Temperature_LivingRoom'),
    triggers.ItemStateUpdateTrigger('Humidity_LivingRoom')
  ],
  execute: () => {
    const temp = parseFloat(items.getItem('Temperature_LivingRoom').state.toString() || '0');
    const humidity = parseFloat(items.getItem('Humidity_LivingRoom').state.toString() || '0');

    if (temp >= COLD_TEMP || humidity >= 58) {
      items.getItem('Ventilation').sendCommand('ON');
      setDecision('VENTILATION_ON_LOCAL_THRESHOLD');
    } else if (temp <= 23.5 && humidity <= 52) {
      items.getItem('Ventilation').sendCommand('OFF');
      setDecision('VENTILATION_OFF_STABLE_ENVIRONMENT');
    }
  }
});

rules.JSRule({
  name: 'Offline alarm when storage degraded and door opens',
  description: 'Graceful degradation + локальна сигналізація',
  triggers: [
    triggers.ItemStateChangeTrigger('Door_Contact', 'OFF', 'ON'),
    triggers.ItemStateChangeTrigger('Local_Storage_Healthy')
  ],
  execute: () => {
    const doorOpen = items.getItem('Door_Contact').state.toString() === 'ON';
    const storageHealthy = items.getItem('Local_Storage_Healthy').state.toString() === 'ON';
    const offline = items.getItem('Offline_Mode').state.toString() === 'ON';

    if (doorOpen && offline && !storageHealthy) {
      items.getItem('Alarm_Buzzer').sendCommand('ON');
      items.getItem('Node_Health').postUpdate('DEGRADED');
      setDecision('ALARM_ON_STORAGE_DEGRADED_WHILE_OFFLINE');
      actions.ScriptExecution.createTimer(time.ZonedDateTime.now().plusSeconds(15), () => {
        items.getItem('Alarm_Buzzer').sendCommand('OFF');
      });
    } else if (storageHealthy) {
      items.getItem('Node_Health').postUpdate('OK');
    }
  }
});

rules.JSRule({
  name: 'Connectivity transition strategy',
  description: 'Стратегія переходу між offline та online recovery',
  triggers: [triggers.ItemStateChangeTrigger('Internet_Reachable')],
  execute: () => {
    const online = items.getItem('Internet_Reachable').state.toString() === 'ON';

    if (online) {
      items.getItem('Offline_Mode').postUpdate('OFF');
      items.getItem('Recovery_Sync_Requested').postUpdate('ON');
      items.getItem('Gateway_Mode').postUpdate('LOCAL_ONLINE_RECOVERY');
      setDecision('CONNECTIVITY_RESTORED_PREPARE_SYNC');
    } else {
      items.getItem('Offline_Mode').postUpdate('ON');
      items.getItem('Gateway_Mode').postUpdate('EDGE_ONLY');
      setDecision('INTERNET_LOST_SWITCHED_TO_EDGE_ONLY');
    }
  }
});

rules.JSRule({
  name: 'Local backup scheduler',
  description: 'Локальний backup-цикл без зовнішніх сервісів',
  triggers: [triggers.GenericCronTrigger('0 0 */6 * * ?')],
  execute: () => {
    items.getItem('Last_Backup_Time').postUpdate(time.ZonedDateTime.now().toString());
    if (items.getItem('Recovery_Sync_Requested').state.toString() === 'ON') {
      items.getItem('Recovery_Sync_Requested').postUpdate('OFF');
      setDecision('LOCAL_STATE_SNAPSHOT_CREATED_AND_SYNC_FLAG_CLEARED');
    } else {
      setDecision('PERIODIC_LOCAL_BACKUP_COMPLETED');
    }
  }
});
