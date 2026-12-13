// What a model on this computer is called in the window.
//
// The catalogue's label where the model has an entry, and otherwise the end
// of its id, which is all there is for a model somebody downloaded outside
// Enio. One function because the name is drawn in two places, the menu in
// the bar and the Models dialog behind it, and they disagreed: the dialog
// said "Qwen4 35B A3B" and the menu said "Qwen4-35B-A3B-GGUF", which the
// owner did not recognise as the model they had installed.

export function modelName(id, catalogue = []) {
  if (!id) return "";
  if (id === "maple") return "Maple";
  const label = catalogue.find((m) => m.id === id)?.label;
  return typeof label === "string" && label.trim() ? label : id.split("/").pop();
}
