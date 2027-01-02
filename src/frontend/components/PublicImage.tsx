import { type ImageName, type ImageProps, usePage } from '../page'

/** One of the files in `public`. */
export const PublicImage = ({ alt, name, style }: ImageProps & { name: ImageName }) => {
  const Drawing = usePage()?.images[name]
  return Drawing ? <Drawing {...alt && { alt }} style={style} /> : <img alt={alt} src={`/${name}.svg`} style={style} />
}
