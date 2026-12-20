export interface NotionSpace {
  id: string
  name: string
}

export interface NotionPage {
  id: string
  title: string
  url: string
  parentId?: string
}
