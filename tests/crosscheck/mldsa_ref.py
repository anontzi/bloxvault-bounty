"""An independent ML-DSA-44 (FIPS 204) implementation, used only by the tests as a cross-check.
Usage: mldsa_ref.py keygen            -> {"pk": hex, "sk": hex}
       mldsa_ref.py sign SK MSG [CTX] -> signature hex (all arguments hex)
Install: pip install dilithium-py"""
import sys, json
from dilithium_py.ml_dsa import ML_DSA_44 as M

if sys.argv[1] == 'keygen':
    pk, sk = M.keygen()
    print(json.dumps({'pk': pk.hex(), 'sk': sk.hex()}))
elif sys.argv[1] == 'sign':
    ctx = bytes.fromhex(sys.argv[4]) if len(sys.argv) > 4 else b''
    print(M.sign(bytes.fromhex(sys.argv[2]), bytes.fromhex(sys.argv[3]), ctx=ctx).hex())
else:
    sys.exit('unknown command')
