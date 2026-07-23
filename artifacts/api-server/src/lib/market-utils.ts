// NSE market hours: 9:15 AM to 3:30 PM IST (Monday-Friday)
// IST is UTC+5:30

export const NSE_OPEN_HOUR = 9;
export const NSE_OPEN_MINUTE = 15;
export const NSE_CLOSE_HOUR = 15;
export const NSE_CLOSE_MINUTE = 30;

export function getNSEMarketStatus() {
  const now = new Date();
  // Convert to IST
  const istOffset = 5.5 * 60 * 60 * 1000;
  const istTime = new Date(now.getTime() + istOffset);
  const day = istTime.getUTCDay(); // 0=Sun, 6=Sat
  const hour = istTime.getUTCHours();
  const minute = istTime.getUTCMinutes();

  const currentMinutes = hour * 60 + minute;
  const openMinutes = NSE_OPEN_HOUR * 60 + NSE_OPEN_MINUTE;
  const closeMinutes = NSE_CLOSE_HOUR * 60 + NSE_CLOSE_MINUTE;

  const isWeekday = day >= 1 && day <= 5;
  const isDuringHours = currentMinutes >= openMinutes && currentMinutes < closeMinutes;
  const isOpen = isWeekday && isDuringHours;

  const pad = (n: number) => String(n).padStart(2, "0");
  const currentTime = `${pad(hour)}:${pad(minute)} IST`;

  let nextOpenTime: string | null = null;
  if (!isOpen) {
    if (!isWeekday || currentMinutes >= closeMinutes) {
      nextOpenTime = "Next trading day at 09:15 IST";
    } else {
      nextOpenTime = "Today at 09:15 IST";
    }
  }

  return {
    isOpen,
    currentTime,
    openTime: "09:15 IST",
    closeTime: "15:30 IST",
    exchange: "NSE",
    nextOpenTime,
    message: isOpen
      ? "NSE market is open"
      : isWeekday
      ? currentMinutes < openMinutes
        ? "Market not yet open today"
        : "Market closed for today"
      : "Market closed (weekend)",
  };
}

export function isMarketOpen(): boolean {
  return getNSEMarketStatus().isOpen;
}
