export const MAX_BAN_MINUTES = 5256000;
export const validBanDuration = (value) => Number.isInteger(value) && value >= 0 && value <= MAX_BAN_MINUTES;
export const banDurationLabel = (value) => value === 0 ? "永久"
  : value % 1440 === 0 ? `${value / 1440}天`
  : value % 60 === 0 ? `${value / 60}小时` : `${value}分钟`;
