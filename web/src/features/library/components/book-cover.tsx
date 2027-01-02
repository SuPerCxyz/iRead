import { useState } from "react"

import type { LibraryCoverRatio } from "../settings/model"
import type { BookSummary } from "../types"
import { coverHrefFor } from "../types"

interface BookCoverProps {
  book: Pick<BookSummary, "bookId" | "title" | "cover">
  variant: "grid" | "detail" | "list"
  ratio?: LibraryCoverRatio
}

const COVER_PALETTES = ["linen", "pine", "navy", "wine"] as const

function coverPalette(bookId: string) {
  let hash = 0
  for (const character of bookId) {
    hash = (hash * 31 + character.charCodeAt(0)) >>> 0
  }
  return COVER_PALETTES[hash % COVER_PALETTES.length]
}

// 只读取同源封面的缩略像素，跨域或不可读图片保留主题色。
function sampleCover(img:HTMLImageElement){
 if(!img.closest(".iread-book__layout,.iread-home__continue"))return
 try{
 const canvas=document.createElement("canvas")
 canvas.width=canvas.height=8
 const ctx=canvas.getContext("2d");if(!ctx)return
 ctx.drawImage(img,0,0,8,8)
 const data=ctx.getImageData(0,0,8,8).data
 let r=0,g=0,b=0
 for(let i=0;i<data.length;i+=4){r+=data[i];g+=data[i+1];b+=data[i+2]}
 img.dataset.coverHue=r>b&&r>g?(b>g?"plum":"clay"):g>b?"leaf":"sea"
 }catch{return}
}
export function BookCover({
  book,
  variant,
  ratio = "original",
}: BookCoverProps) {
  // 服务端派生封面可能被缓存清理删除，而 DTO 仍返回旧 href；按 href 记录失败，
  // 只回退当前地址，避免换书或重新整理后把旧失败状态带到新封面。
  const [failedHref, setFailedHref] = useState<string | null>(null)
  const href = coverHrefFor(
    book.cover,
    variant === "detail" ? "detail" : "grid",
  )
  const failed = href !== null && failedHref === href
  const hasImage = href !== null && !failed
  const className = `iread-book-cover iread-book-cover--${variant}`
  return (
    <div className={className} data-cover-state={hasImage ? "image" : "fallback"}
      data-cover-ratio={ratio === "3:4" ? ratio : "2:3"}>
      {hasImage ? (
        <img
          key={href}
          className="iread-book-cover__image"
          src={href}
          alt={`${book.title} 封面`}
          loading={variant === "detail" ? "eager" : "lazy"}
          decoding="async"
          onLoad={e=>sampleCover(e.currentTarget)}
          onError={() => setFailedHref(href)}
        />
      ) : (
        <div className="iread-book-cover__fallback" data-cover-palette={coverPalette(book.bookId)}>
          <span className="iread-book-cover__art" aria-hidden="true" />
          <span className="iread-book-cover__title" title={book.title}>
            {book.title}
          </span>
        </div>
      )}
    </div>
  )
}
