// Shows a plain date such as an application deadline ("2027-01-01"). JavaScript reads one as
// midnight UTC, which is still the day before in the Americas, so it is shown in UTC too.
export const formatDay = (day, options) =>
  day ? new Date(day).toLocaleDateString("en-US", { ...options, timeZone: "UTC" }) : "Not specified";
