export interface NotionSpace {
  id: string
  name: string
  sections?: string[]
  search?: boolean
  database?: boolean
}

export interface NotionPage {
  id: string
  title: string
  url: string
  parentId?: string
  icon?: string
  updated?: string
}
