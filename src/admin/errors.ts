export const ADMIN = {
  refused: "The request was refused.",
  signIn: "Sign-in was refused.",
  session: "The session is missing or expired.",
  bind: "The admin cannot listen on that address.",
  habit: "A habit needs consent.",
  quiet: "That time is in quiet hours.",
  station: "The station URL was refused.",
  calendar: "The calendar address must stay on the home network.",
  dataKey: "The admin data key is missing.",
  cloud: "Cloud fallback is not available.",
  unreadable: "The admin data could not be read.",
} as const;
