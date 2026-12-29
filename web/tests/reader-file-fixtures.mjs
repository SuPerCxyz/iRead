import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"

export function pdfFixture(native = false, pages = 3, padding = 0, exactBytes = 0) {
  assert.ok(!native || pages === 3)
  const kids = Array.from({ length: pages }, (_, index) => (4 + index * (padding ? 1 : 2)) + " 0 R").join(" ")
  const objects = [`<< /Type /Catalog /Pages 2 0 R${native ? " /Outlines 10 0 R" : ""} >>`, `<< /Type /Pages /Kids [${kids}] /Count ${pages} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
  const streams = []
  for (let number = 1; number <= pages; number++) {
    const content = `${padding ? "%" + " ".repeat(padding) + "\n" : ""}0 0 1 rg 40 550 200 80 re f\nBT /F1 32 Tf 0 0 0 rg 40 680 Td (Actual PDF page ${number}) Tj ET\n`
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 750] /Resources << /Font << /F1 3 0 R >> >> /Contents ${padding ? 3 + pages + number : 4 + number * 2 - 1} 0 R >>`)
    const target = padding ? streams : objects
    target.push(`<< /Length ${content.length} >>\nstream\n${content}endstream`)
  }
  objects.push(...streams)
  if (native) objects.push("<< /Type /Outlines /First 11 0 R /Last 11 0 R /Count 1 >>",
    "<< /Title (Native page two) /Parent 10 0 R /Dest [6 0 R /XYZ 42 690 0] >>")
  let pdf = "%PDF-1.4\n"
  const positions = objects.map((object, index) => {
    const position = pdf.length
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
    return position
  })
  const trailer = `xref\n0 ${positions.length + 1}\n0000000000 65535 f \n${positions.map(pos => `${String(pos).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${positions.length + 1} /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`
  const extra = exactBytes ? exactBytes - pdf.length - trailer.length : 0
  const offset = pdf.length + extra
  const tail = trailer.replace(`startxref\n${pdf.length}`, `startxref\n${offset}`)
  return Buffer.from(pdf + " ".repeat(extra) + tail)
}

export async function uploadFixture(base, api, extension, data) {
  const intent = await api.post("/api/v1/uploads", { clientUploadId: randomUUID(), fileName: `range-${randomUUID()}.${extension}`, byteSize: data.length })
  assert.equal(intent.status, 201)
  const response = await api.request.put(`/api/v1/uploads/${intent.payload.data.uploadId}/content`, {
    headers: { Origin: base.origin, "X-CSRF-Token": api.csrfToken, "Content-Type": "application/octet-stream" }, data,
  })
  assert.ok(response.ok(), `upload ${extension} returned ${response.status()}`)
  const book = (await response.json()).data
  const id = book.bookId ?? book.duplicateOfBookId
  for (let attempt = 0; attempt < 150; attempt++) {
    const detail = (await api.get(`/api/v1/books/${id}`)).payload.data
    if (detail?.status === "ready") return id
    assert.notEqual(detail?.status, "error", `index failed for ${extension}`)
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  assert.fail(`index timed out for ${extension}`)
}
