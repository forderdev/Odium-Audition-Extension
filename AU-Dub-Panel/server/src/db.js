// postgres.js bağlantısının üstünde ince katman: one / all / run (etkilenen satır sayısı) / tx.

// int8 sütunlar (zaman damgası, ms) JavaScript sayısına sığar; metin olarak gelmesin.
export const PG_OPTIONS = {
  max: 1,
  idle_timeout: 20,
  connect_timeout: 10,
  prepare: false, // Supabase'in bağlantı havuzuyla da çalışsın
  onnotice() {},
  types: { int8: { to: 20, from: [20], parse: Number, serialize: String } }
};

export function createDb(sql) {
  return {
    all: async (text, params) => [...(await sql.unsafe(text, params))],
    one: async (text, params) => (await sql.unsafe(text, params))[0] || null,
    run: async (text, params) => (await sql.unsafe(text, params)).count,
    tx: (list) => sql.begin(async (t) => { for (const [text, params] of list) await t.unsafe(text, params); })
  };
}
