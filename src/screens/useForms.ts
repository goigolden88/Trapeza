import { useState } from 'react'

/**
 * Открытые формы правки списка: id записи → что в форме набрано (Р-86).
 *
 * Живут над списком, а не в самой форме: ответ ИИ или другое устройство могут
 * переставить запись в другую категорию или приём, форма там рисуется заново —
 * а набранное остаётся.
 */
export type Forms<Form> = {
  /** Набранное; `undefined` — форма закрыта. */
  get: (id: string) => Form | undefined
  /** Открывает форму и закрывает прочие из `among` — соседей по списку. */
  open: (id: string, form: Form, among: readonly string[]) => void
  /** Правит набранное; закрытую форму не открывает. */
  change: (id: string, change: (form: Form) => Form) => void
  close: (id: string) => void
}

export function useForms<Form>(): Forms<Form> {
  const [forms, setForms] = useState<ReadonlyMap<string, Form>>(new Map())

  return {
    get: (id) => forms.get(id),
    open: (id, form, among) =>
      setForms((was) => new Map([...was].filter(([each]) => !among.includes(each))).set(id, form)),
    change: (id, change) =>
      setForms((was) => {
        const form = was.get(id)
        return form === undefined ? was : new Map(was).set(id, change(form))
      }),
    close: (id) => setForms((was) => new Map([...was].filter(([each]) => each !== id))),
  }
}
