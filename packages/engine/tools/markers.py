import sys
import numpy as np
from PIL import Image
from scipy import ndimage

img = np.asarray(Image.open(sys.argv[1]).convert('RGB')).astype(int)
print('size', img.shape)
r, g, b = img[..., 0], img[..., 1], img[..., 2]
red = (r > 190) & (g < 90) & (b < 90)
lab, n = ndimage.label(red)
cents = ndimage.center_of_mass(red, lab, range(1, n + 1))
sizes = ndimage.sum(red, lab, range(1, n + 1))
pts = [(round(c[1]), round(c[0]), int(s)) for c, s in zip(cents, sizes) if s > 15]
for p in sorted(pts, key=lambda p: (p[0])):
    print(p)
