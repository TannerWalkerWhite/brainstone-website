// Welcome flow: greeting + quick replies. Plain scripted menu, no AI, no live person.
export default async function home(ui, ctx) {
  const { config } = ctx;
  ui.say("Hi, I'm BrainStone's site helper. I'm an automated assistant, not a live person. Want a free report on your business website?");
  for (;;) {
    const pick = await ui.choices([
      { id: "report", label: "Get my free website report", primary: true, cta: "chat-report" },
      { id: "home", label: "I need help with my home tech", cta: "chat-home" },
      { href: config.phoneHref, label: "Call Tanner", cta: "chat-call" },
    ]);
    if (pick === "report") return ctx.start("report");
    if (pick === "home") {
      ui.say("We can help with home Wi-Fi, computers, phones and printers. You can read about our Home IT Audit, or send us a note and we'll call you back.");
      const next = await ui.choices([
        { href: "/home-it", label: "See the Home IT Audit", cta: "chat-home-audit" },
        { href: "/intake", label: "Send us a note", cta: "chat-home-note" },
        { id: "back", label: "Back" },
      ]);
      if (next === "back") { ui.say("Okay. What would you like to do?"); continue; }
    }
  }
}
