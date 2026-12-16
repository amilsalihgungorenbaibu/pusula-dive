function normalizeName(value) {
  return String(value || "")
    .replace(/[Iıİ]/g, "i")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase("tr-TR")
    .replace(/[^\p{L}\p{N}]/gu, "");
}

function matchesName(name, query) {
  const wanted = normalizeName(query);
  if (wanted.length < 4) return false;
  if (normalizeName(name) === wanted) return true;
  return name.split(/\s+/u).slice(0, -1).some((_, index, words) =>
    normalizeName(words.slice(0, index + 1).join(" ")) === wanted
  );
}

async function findAndAct(bridge, args, { canProceed = () => true } = {}) {
  try {
    return await bridge.uiaFindAct(args);
  } catch (error) {
    if (!/Eslestirilen UIA ogesi bulunamadi/i.test(error?.message || "") ||
        args.occurrence > 1 || args.action !== "invoke") throw error;

    const tree = await bridge.getUiaTree({
      hwnd: args.hwnd,
      role: args.role,
      maxElements: 200,
      excludePid: args.excludePid
    });
    if (tree.elements.length >= 200) {
      throw new Error("Pencerede çok fazla öğe var; hedefi daha açık belirtin.");
    }
    const matches = tree.elements.filter((element) =>
      element.enabled && element.name && matchesName(element.name, args.query)
    );
    if (matches.length > 1) {
      throw new Error("Benzer adlı birden fazla öğe bulundu; daha açık bir ad belirtin.");
    }
    if (!matches.length) {
      throw new Error("Ekranda eşleşen öğe bulunamadı. Görünür olduğundan emin olun veya adını daha açık söyleyin.");
    }
    if (!canProceed()) throw new Error("Bilgisayar kontrolü kapandığı için işlem yapılmadı.");
    return bridge.uiaFindAct({ ...args, hwnd: tree.hwnd, query: matches[0].name });
  }
}

module.exports = { findAndAct };
